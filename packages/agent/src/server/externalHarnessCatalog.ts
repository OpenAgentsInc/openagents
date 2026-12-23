/**
 * Local Computer Multi-Harness Session Catalog (`#15038`).
 *
 * Incrementally indexes & tails local coding transcripts (JSONL, ATIF/JSON, and read-only
 * SQLite session stores) across Psionic Code, Claude Code, Codex, Cursor, Gemini CLI,
 * Antigravity, OpenCode, and Hermes into `~/.openagents/psionic-code/harness-catalog.sqlite`
 * with FTS5 full-text search (`< 5 ms` warm queries) and debounced `fs.watch` live tailing
 * onto `EventFeed` (`catalog.updated`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import {
  convertConversationImport,
  type ImportedTurnEventInput
} from "@openagentsinc/shared/atif-conversation-import.ts"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import { isNetworkFilesystemPath } from "../psionic-engine/sqlite/migrations.ts"
import type { EventFeedShape } from "./eventFeed.ts"

export type ExternalHarnessName =
  | "psionic-code"
  | "claude-code"
  | "codex"
  | "cursor"
  | "gemini-cli"
  | "antigravity"
  | "opencode"
  | "hermes"

export type ExternalCatalogControlMode = "observed_active" | "handoff_ready"

export interface ExternalCatalogRoot {
  readonly harness: ExternalHarnessName
  readonly dir: string
  readonly maxDepth?: number | undefined
}

export interface ExternalCatalogSessionSummary {
  readonly catalogId: string
  readonly harness: ExternalHarnessName
  readonly externalSessionId: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly turnCount: number
  readonly messageCount: number
  readonly stepCount: number
  readonly controlMode: ExternalCatalogControlMode
  readonly sourcePath?: string | undefined
}

export interface ExternalCatalogSessionDetail extends ExternalCatalogSessionSummary {
  readonly events: ReadonlyArray<ImportedTurnEventInput>
}

interface DiscoveredCatalogSource {
  readonly harness: ExternalHarnessName
  readonly sourceKind: "jsonl" | "sqlite"
  readonly filePath: string
  readonly mtimeMs: number
  readonly size: number
}

interface CatalogSourceCursorRow {
  readonly source_key: string
  readonly mtime_ms: number
  readonly byte_size: number
  readonly byte_offset: number
  readonly last_rowid: number
}

interface CatalogSessionDbRow {
  readonly catalog_id: string
  readonly harness: ExternalHarnessName
  readonly external_session_id: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly updated_at_ms: number
  readonly turn_count: number
  readonly message_count: number
  readonly step_count: number
  readonly control_mode: string
  readonly events_tail_json: string
  readonly source_path: string
}

interface CatalogUpdatedDelta {
  readonly summary: ExternalCatalogSessionSummary
  readonly deltaEvents: ReadonlyArray<ImportedTurnEventInput>
}

export const DEFAULT_ACTIVE_WRITER_WINDOW_MS = 10_000
const DEFAULT_SYNC_TTL_MS = 1_500
const DEFAULT_WATCH_DEBOUNCE_MS = 75
const MAX_SCANNED_FILES_PER_ROOT = 60
const MAX_SUBDIRS_PER_LEVEL = 400
const MAX_VISITED_DIRS_PER_ROOT = 1_000
const MAX_TRANSCRIPT_FILE_BYTES = 64 * 1024 * 1024 // 64 MiB incremental tailing cap
const MAX_EVENTS_TAIL = 250
const MAX_FTS_SNIPPET_CHARS = 16_000

export function resolveDefaultHarnessCatalogDbPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "harness-catalog.sqlite")
}

export function defaultExternalCatalogRoots(
  homeDir: string = os.homedir(),
  explicitRoots?: ReadonlyArray<ExternalCatalogRoot>
): ReadonlyArray<ExternalCatalogRoot> {
  if (explicitRoots !== undefined) {
    return explicitRoots
  }
  const claudeAppSupport =
    process.platform === "darwin"
      ? path.join(homeDir, "Library", "Application Support", "Claude")
      : process.platform === "win32"
        ? path.join(process.env["APPDATA"] ?? path.join(homeDir, "AppData", "Roaming"), "Claude")
        : path.join(homeDir, ".config", "Claude")

  return [
    { harness: "psionic-code", dir: path.join(homeDir, ".openagents", "psionic-code", "sessions"), maxDepth: 3 },
    { harness: "claude-code", dir: path.join(homeDir, ".claude", "projects"), maxDepth: 4 },
    { harness: "claude-code", dir: path.join(claudeAppSupport, "claude-code-sessions"), maxDepth: 4 },
    { harness: "codex", dir: path.join(homeDir, ".codex", "sessions"), maxDepth: 5 },
    { harness: "cursor", dir: path.join(homeDir, ".cursor", "projects"), maxDepth: 5 },
    { harness: "gemini-cli", dir: path.join(homeDir, ".gemini", "tmp"), maxDepth: 4 },
    { harness: "antigravity", dir: path.join(homeDir, ".gemini", "antigravity", "brain"), maxDepth: 4 },
    { harness: "opencode", dir: path.join(homeDir, ".local", "share", "opencode"), maxDepth: 4 },
    { harness: "hermes", dir: path.join(homeDir, ".hermes", "sessions"), maxDepth: 3 }
  ]
}

function classifySourceFile(
  name: string,
  harness: ExternalHarnessName
): "jsonl" | "sqlite" | undefined {
  const lower = name.toLowerCase()
  if (
    lower.includes("full.jsonl") ||
    lower.endsWith(".lock") ||
    lower.endsWith("-wal") ||
    lower.endsWith("-shm") ||
    lower.endsWith("-journal") ||
    lower === "harness-catalog.sqlite" ||
    lower === "catalog.sqlite" ||
    lower.startsWith(".")
  ) {
    return undefined
  }
  if (lower.endsWith(".sqlite") || lower.endsWith(".sqlite3") || lower.endsWith(".db")) {
    return "sqlite"
  }
  if (harness === "antigravity") {
    return lower === "transcript.jsonl" ? "jsonl" : undefined
  }
  if (lower.endsWith(".jsonl") || lower.endsWith(".atif.json") || lower.endsWith(".json")) {
    return "jsonl"
  }
  return undefined
}

function statEffectiveSource(
  filePath: string,
  sourceKind: "jsonl" | "sqlite"
): { readonly mtimeMs: number; readonly size: number } | undefined {
  try {
    const st = fs.statSync(filePath)
    if (st.size <= 16 || st.size > MAX_TRANSCRIPT_FILE_BYTES) return undefined
    if (sourceKind === "sqlite") {
      try {
        const walSt = fs.statSync(`${filePath}-wal`)
        return {
          mtimeMs: Math.max(st.mtimeMs, walSt.mtimeMs),
          size: st.size + walSt.size
        }
      } catch {
        return { mtimeMs: st.mtimeMs, size: st.size }
      }
    }
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return undefined
  }
}

function collectAntigravityBrainSources(rootDir: string): ReadonlyArray<DiscoveredCatalogSource> {
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return []
  }

  const collected: Array<DiscoveredCatalogSource> = []
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "blobs") continue
    const full = path.join(rootDir, ent.name)
    if (ent.isFile()) {
      const sourceKind = classifySourceFile(ent.name, "antigravity")
      if (!sourceKind) continue
      const stat = statEffectiveSource(full, sourceKind)
      if (stat) {
        collected.push({
          harness: "antigravity",
          sourceKind,
          filePath: full,
          mtimeMs: stat.mtimeMs,
          size: stat.size
        })
      }
      continue
    }
    if (!ent.isDirectory()) continue

    // Fast-path across ALL top-level UUID directories without any unsorted early cap:
    // standard layout `<brain>/<uuid>/.system_generated/logs/transcript.jsonl`,
    // with cheap fallback `<brain>/<uuid>/transcript.jsonl`.
    const primaryTranscript = path.join(full, ".system_generated", "logs", "transcript.jsonl")
    const primaryStat = statEffectiveSource(primaryTranscript, "jsonl")
    if (primaryStat) {
      collected.push({
        harness: "antigravity",
        sourceKind: "jsonl",
        filePath: primaryTranscript,
        mtimeMs: primaryStat.mtimeMs,
        size: primaryStat.size
      })
      continue
    }
    const fallbackTranscript = path.join(full, "transcript.jsonl")
    const fallbackStat = statEffectiveSource(fallbackTranscript, "jsonl")
    if (fallbackStat) {
      collected.push({
        harness: "antigravity",
        sourceKind: "jsonl",
        filePath: fallbackTranscript,
        mtimeMs: fallbackStat.mtimeMs,
        size: fallbackStat.size
      })
    }
  }

  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, MAX_SCANNED_FILES_PER_ROOT)
}

function collectRecentSources(
  rootDir: string,
  harness: ExternalHarnessName,
  maxDepth: number
): ReadonlyArray<DiscoveredCatalogSource> {
  if (!fs.existsSync(rootDir)) return []
  if (harness === "antigravity") {
    return collectAntigravityBrainSources(rootDir)
  }

  const collected: Array<DiscoveredCatalogSource> = []
  let visitedDirs = 0

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || visitedDirs >= MAX_VISITED_DIRS_PER_ROOT) return
    visitedDirs += 1
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const subdirs: Array<{ readonly full: string; readonly mtimeMs: number }> = []
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "blobs") continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (depth < maxDepth) {
          let mtimeMs = 0
          try {
            mtimeMs = fs.statSync(full).mtimeMs
          } catch {
            mtimeMs = 0
          }
          subdirs.push({ full, mtimeMs })
        }
      } else if (ent.isFile()) {
        const sourceKind = classifySourceFile(ent.name, harness)
        if (!sourceKind) continue
        const stat = statEffectiveSource(full, sourceKind)
        if (stat) {
          collected.push({
            harness,
            sourceKind,
            filePath: full,
            mtimeMs: stat.mtimeMs,
            size: stat.size
          })
        }
      }
    }
    if (subdirs.length > 0) {
      subdirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const limit = Math.min(subdirs.length, MAX_SUBDIRS_PER_LEVEL)
      for (let i = 0; i < limit; i += 1) {
        if (visitedDirs >= MAX_VISITED_DIRS_PER_ROOT) break
        walk(subdirs[i]!.full, depth + 1)
      }
    }
  }

  walk(rootDir, 0)
  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, MAX_SCANNED_FILES_PER_ROOT)
}

function computeCatalogId(
  harness: ExternalHarnessName,
  filePath: string,
  subKey?: string
): string {
  const key = subKey ? `${harness}:${filePath}#${subKey}` : `${harness}:${filePath}`
  const digest = crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 16)
  return `cat_${harness}_${digest}`
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM"
  }
}

function hasActiveWriterLockOrPid(sourcePath: string): boolean {
  if (!sourcePath) return false
  const dir = path.dirname(sourcePath)
  const ext = path.extname(sourcePath)
  const stem = path.basename(sourcePath, ext)
  const lockCandidates = [
    `${sourcePath}.lock`,
    path.join(dir, `${stem}.lock`),
    path.join(dir, ".lock")
  ]
  for (const candidate of lockCandidates) {
    try {
      if (!fs.existsSync(candidate)) continue
      const raw = fs.readFileSync(candidate, "utf8").trim()
      if (raw.length === 0) return true
      const parsedPid = Number.parseInt(raw, 10)
      if (Number.isInteger(parsedPid) && parsedPid > 1) {
        if (isPidAlive(parsedPid)) return true
        continue
      }
      try {
        const obj = JSON.parse(raw) as { pid?: unknown }
        if (typeof obj.pid === "number" && isPidAlive(obj.pid)) return true
      } catch {
        return true
      }
    } catch {
      // Ignore unreadable lock candidate
    }
  }
  const pidCandidate = path.join(dir, `${stem}.pid`)
  try {
    if (fs.existsSync(pidCandidate)) {
      const pid = Number.parseInt(fs.readFileSync(pidCandidate, "utf8").trim(), 10)
      if (isPidAlive(pid)) return true
    }
  } catch {
    // Ignore unreadable pid file
  }
  return false
}

function probeLiveSourceMtimeMs(sourcePath: string): number {
  if (!sourcePath) return 0
  let maxMtimeMs = 0
  try {
    const st = fs.statSync(sourcePath)
    if (st.isFile() && st.mtimeMs > maxMtimeMs) {
      maxMtimeMs = st.mtimeMs
    }
  } catch {
    return 0
  }
  const lower = sourcePath.toLowerCase()
  if (lower.endsWith(".db") || lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")) {
    for (const suffix of ["-wal", "-shm"]) {
      try {
        const sideSt = fs.statSync(`${sourcePath}${suffix}`)
        if (sideSt.mtimeMs > maxMtimeMs) {
          maxMtimeMs = sideSt.mtimeMs
        }
      } catch {
        // Optional WAL/SHM companion absent
      }
    }
  }
  return Math.floor(maxMtimeMs)
}

function isSqliteBusyError(err: unknown): boolean {
  if (!err) return false
  if (typeof err === "object") {
    const rec = err as {
      readonly code?: unknown
      readonly errcode?: unknown
      readonly errstr?: unknown
      readonly message?: unknown
    }
    if (rec.errcode === 5 || rec.errcode === 6) return true
    if (
      typeof rec.code === "string" &&
      /SQLITE_BUSY|SQLITE_LOCKED/i.test(rec.code)
    ) {
      return true
    }
    if (
      typeof rec.errstr === "string" &&
      /busy|locked/i.test(rec.errstr)
    ) {
      return true
    }
    if (
      typeof rec.message === "string" &&
      /SQLITE_BUSY|SQLITE_LOCKED|database is locked|table is locked/i.test(rec.message)
    ) {
      return true
    }
  }
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|table is locked/i.test(String(err))
}

interface AntigravityConversationMeta {
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly isActive: boolean
}

function resolveAntigravityTranscriptContext(filePath: string): {
  readonly conversationId: string
  readonly antigravityDir: string
} | undefined {
  if (!filePath) return undefined
  const parent1 = path.dirname(filePath)
  const base1 = path.basename(parent1)
  let convoDir: string
  if (base1 === "logs") {
    const parent2 = path.dirname(parent1)
    if (path.basename(parent2) === ".system_generated") {
      convoDir = path.dirname(parent2)
    } else {
      convoDir = parent1
    }
  } else {
    convoDir = parent1
  }
  const conversationId = path.basename(convoDir)
  if (
    !conversationId ||
    conversationId === "." ||
    conversationId === "brain" ||
    conversationId === "logs" ||
    conversationId === ".system_generated"
  ) {
    return undefined
  }
  const brainDir = path.dirname(convoDir)
  const antigravityDir =
    path.basename(brainDir) === "brain" ? path.dirname(brainDir) : brainDir
  return { conversationId, antigravityDir }
}

function parseAntigravityWorkspaceUri(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let candidate: string | undefined
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && item.trim().length > 0) {
            candidate = item.trim()
            break
          }
        }
      }
    } catch {
      return undefined
    }
  } else {
    candidate = trimmed
  }
  if (!candidate) return undefined
  if (candidate.startsWith("file://")) {
    try {
      return fileURLToPath(candidate)
    } catch {
      return undefined
    }
  }
  return candidate
}

function hasActiveAntigravityPresenceLock(
  antigravityDir: string,
  conversationId: string,
  nowMs: number,
  activeWindowMs: number
): boolean {
  if (!antigravityDir || !conversationId) return false
  const lockPath = path.join(antigravityDir, "presence", `${conversationId}.lock`)
  try {
    const st = fs.statSync(lockPath)
    if (!st.isFile()) return false
    if (st.size > 0 && st.size <= 4_096) {
      const raw = fs.readFileSync(lockPath, "utf8").trim()
      if (raw.length > 0) {
        const parsedPid = Number.parseInt(raw, 10)
        if (Number.isInteger(parsedPid) && parsedPid > 1) {
          return isPidAlive(parsedPid)
        }
        try {
          const obj = JSON.parse(raw) as { pid?: unknown }
          if (typeof obj.pid === "number") {
            return isPidAlive(obj.pid)
          }
        } catch {
          // Fall through to mtime check
        }
      }
    }
    // Antigravity leaves 0-byte `presence/<uuid>.lock` files behind after a conversation closes,
    // so only treat an empty lock file as active if it was touched within `activeWindowMs`.
    return nowMs - st.mtimeMs < activeWindowMs
  } catch {
    return false
  }
}

function computeControlMode(
  updatedAtMs: number,
  sourcePath: string,
  nowMs: number,
  activeWindowMs: number
): ExternalCatalogControlMode {
  const liveMtimeMs = probeLiveSourceMtimeMs(sourcePath)
  const effectiveUpdatedAtMs = Math.max(updatedAtMs, liveMtimeMs)
  if (nowMs - effectiveUpdatedAtMs < activeWindowMs) {
    return "observed_active"
  }
  if (hasActiveWriterLockOrPid(sourcePath)) {
    return "observed_active"
  }
  return "handoff_ready"
}

function extractExternalSessionIdFromJsonl(
  rawPrefix: string,
  filePath: string,
  harness?: ExternalHarnessName
): string {
  if (harness === "antigravity") {
    const agyCtx = resolveAntigravityTranscriptContext(filePath)
    if (agyCtx?.conversationId) {
      return agyCtx.conversationId
    }
  }
  const lines = rawPrefix.split("\n")
  for (let i = 0; i < Math.min(lines.length, 24); i += 1) {
    const trimmed = lines[i]?.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      for (const key of ["sessionId", "session_id", "threadId", "thread_id", "conversationId"]) {
        const val = obj[key]
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim()
        }
      }
      if (typeof obj["payload"] === "object" && obj["payload"] !== null) {
        const payload = obj["payload"] as Record<string, unknown>
        if (typeof payload["id"] === "string" && payload["id"].trim().length > 0) {
          return payload["id"].trim()
        }
      }
    } catch {
      // Ignore malformed line
    }
  }
  return path.basename(filePath, path.extname(filePath))
}

function buildSnippetText(
  title: string,
  cwd: string,
  events: ReadonlyArray<ImportedTurnEventInput>
): string {
  const parts: Array<string> = [title, cwd]
  let totalLen = title.length + cwd.length + 2
  for (let i = events.length - 1; i >= 0 && totalLen < MAX_FTS_SNIPPET_CHARS; i -= 1) {
    const ev = events[i]!
    const text = ev.text.trim() || ev.toolName.trim()
    if (!text) continue
    const clipped = text.slice(0, 800)
    parts.push(clipped)
    totalLen += clipped.length + 1
  }
  return parts.join("\n").slice(0, MAX_FTS_SNIPPET_CHARS)
}

function buildFtsMatchExpression(rawQuery: string): string | undefined {
  const tokens = rawQuery.match(/[A-Za-z0-9_]+/g)
  if (!tokens || tokens.length === 0) return undefined
  const clauses: Array<string> = []
  for (const tok of tokens.slice(0, 12)) {
    const clean = tok.trim()
    if (clean.length === 0) continue
    clauses.push(`"${clean}"*`)
  }
  return clauses.length > 0 ? clauses.join(" AND ") : undefined
}

function makeSyntheticTurnEvent(input: {
  readonly sequence: number
  readonly kind: ImportedTurnEventInput["kind"]
  readonly text: string
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly model: string
  readonly workspace: string
  readonly createdAtMs: number
}): ImportedTurnEventInput {
  return {
    turn: `inc_${input.sequence}`,
    sequence: input.sequence,
    kind: input.kind,
    text: redactAtifContent(input.text).slice(0, 12_000),
    toolId: input.toolName ? `tc_${input.sequence}` : "",
    toolName: input.toolName ?? "",
    toolArgs: input.toolArgs ? redactAtifContent(input.toolArgs).slice(0, 4_000) : "",
    diff: "",
    failed: false,
    approvalStatus: "",
    compute: "local",
    model: input.model,
    costMsat: 0,
    sourceDevice: "local",
    workspace: input.workspace,
    usage: null,
    stopReason: "",
    createdAtMs: input.createdAtMs
  }
}

function parseJsonlDeltaLinesFallback(
  rawDelta: string,
  startSeq: number,
  fallbackModel: string,
  fallbackWorkspace: string,
  nowMs: number
): ReadonlyArray<ImportedTurnEventInput> {
  const out: Array<ImportedTurnEventInput> = []
  let seq = startSeq
  for (const rawLine of rawDelta.split("\n")) {
    const line = rawLine.trim()
    if (!line || line[0] !== "{") continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const type = typeof obj["type"] === "string" ? obj["type"] : ""
    const msg =
      typeof obj["message"] === "object" && obj["message"] !== null
        ? (obj["message"] as Record<string, unknown>)
        : obj
    const role =
      typeof msg["role"] === "string"
        ? msg["role"]
        : type === "user" || type === "assistant"
          ? type
          : ""
    const content = msg["content"]
    if (role === "user") {
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((c) =>
                  typeof c === "object" && c !== null && typeof (c as Record<string, unknown>)["text"] === "string"
                    ? String((c as Record<string, unknown>)["text"])
                    : ""
                )
                .filter(Boolean)
                .join("\n")
            : ""
      if (text.trim().length > 0) {
        seq += 1
        out.push(
          makeSyntheticTurnEvent({
            sequence: seq,
            kind: "user_message",
            text,
            model: fallbackModel,
            workspace: fallbackWorkspace,
            createdAtMs: nowMs
          })
        )
      }
    } else if (role === "assistant") {
      if (typeof content === "string" && content.trim().length > 0) {
        seq += 1
        out.push(
          makeSyntheticTurnEvent({
            sequence: seq,
            kind: "text_delta",
            text: content,
            model: fallbackModel,
            workspace: fallbackWorkspace,
            createdAtMs: nowMs
          })
        )
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== "object" || block === null) continue
          const b = block as Record<string, unknown>
          if (b["type"] === "text" && typeof b["text"] === "string" && b["text"].trim()) {
            seq += 1
            out.push(
              makeSyntheticTurnEvent({
                sequence: seq,
                kind: "text_delta",
                text: b["text"],
                model: fallbackModel,
                workspace: fallbackWorkspace,
                createdAtMs: nowMs
              })
            )
          } else if (b["type"] === "tool_use" && typeof b["name"] === "string") {
            seq += 1
            out.push(
              makeSyntheticTurnEvent({
                sequence: seq,
                kind: "tool_call",
                text: b["name"],
                toolName: b["name"],
                toolArgs: JSON.stringify(b["input"] ?? {}),
                model: fallbackModel,
                workspace: fallbackWorkspace,
                createdAtMs: nowMs
              })
            )
          }
        }
      }
    }
  }
  return out
}

function hardenCatalogSqlitePermissions(dbPath: string): void {
  if (!dbPath || dbPath === ":memory:") return
  for (const target of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(target)) {
        fs.chmodSync(target, 0o600)
      }
    } catch {
      // Best-effort on Windows / restricted filesystems
    }
  }
}

function openCatalogSqliteDatabase(dbPath: string): DatabaseSync {
  const preferDelete = dbPath === ":memory:" || isNetworkFilesystemPath(dbPath)
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(dbPath, { open: true })
  db.exec("PRAGMA busy_timeout = 5000;")
  if (preferDelete) {
    db.exec("PRAGMA journal_mode = DELETE;")
  } else {
    try {
      const row = db.prepare("PRAGMA journal_mode = WAL;").get() as
        | { journal_mode?: string }
        | undefined
      if (String(row?.journal_mode ?? "").toLowerCase() !== "wal") {
        db.exec("PRAGMA journal_mode = DELETE;")
      }
    } catch {
      db.exec("PRAGMA journal_mode = DELETE;")
    }
  }
  db.exec("PRAGMA synchronous = NORMAL;")
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_sources (
      source_key TEXT PRIMARY KEY,
      harness TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('jsonl','sqlite')),
      file_path TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      byte_size INTEGER NOT NULL,
      byte_offset INTEGER NOT NULL,
      last_rowid INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS catalog_sessions (
      catalog_id TEXT PRIMARY KEY,
      harness TEXT NOT NULL,
      external_session_id TEXT NOT NULL,
      title TEXT NOT NULL,
      cwd TEXT NOT NULL,
      model TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      turn_count INTEGER NOT NULL,
      message_count INTEGER NOT NULL,
      step_count INTEGER NOT NULL,
      control_mode TEXT NOT NULL,
      events_tail_json TEXT NOT NULL,
      source_path TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_sessions_updated
      ON catalog_sessions(updated_at_ms DESC);

    CREATE INDEX IF NOT EXISTS idx_catalog_sessions_harness_updated
      ON catalog_sessions(harness, updated_at_ms DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS catalog_sessions_fts USING fts5(
      catalog_id UNINDEXED,
      title,
      cwd,
      harness,
      snippet_text,
      tokenize = 'porter unicode61 remove_diacritics 2',
      prefix = '2 3'
    );
  `)
  hardenCatalogSqlitePermissions(dbPath)
  return db
}

function readIncrementalUtf8Slice(
  filePath: string,
  byteOffset: number,
  totalSize: number
): { readonly text: string; readonly nextByteOffset: number } | undefined {
  const toRead = totalSize - byteOffset
  if (toRead <= 0) return { text: "", nextByteOffset: byteOffset }
  let fd: number | undefined
  try {
    fd = fs.openSync(filePath, "r")
    const buf = Buffer.allocUnsafe(toRead)
    const bytesRead = fs.readSync(fd, buf, 0, toRead, byteOffset)
    if (bytesRead <= 0) return { text: "", nextByteOffset: byteOffset }
    const slice = buf.subarray(0, bytesRead)
    const lastNl = slice.lastIndexOf(0x0a)
    if (lastNl === slice.byteLength - 1) {
      return {
        text: slice.toString("utf8"),
        nextByteOffset: byteOffset + slice.byteLength
      }
    }
    const tailText = lastNl >= 0 ? slice.subarray(lastNl + 1).toString("utf8").trim() : slice.toString("utf8").trim()
    if (tailText.length > 0) {
      try {
        JSON.parse(tailText)
        return {
          text: slice.toString("utf8"),
          nextByteOffset: byteOffset + slice.byteLength
        }
      } catch {
        if (lastNl >= 0) {
          const complete = slice.subarray(0, lastNl + 1)
          return {
            text: complete.toString("utf8"),
            nextByteOffset: byteOffset + complete.byteLength
          }
        }
        return { text: "", nextByteOffset: byteOffset }
      }
    }
    return {
      text: slice.toString("utf8"),
      nextByteOffset: byteOffset + slice.byteLength
    }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error
      }
    }
  }
}

export interface ExternalHarnessCatalogOptions {
  readonly homeDir?: string | undefined
  readonly roots?: ReadonlyArray<ExternalCatalogRoot> | undefined
  readonly defaultCwd?: string | undefined
  readonly dbPath?: string | false | undefined
  readonly activeWindowMs?: number | undefined
  readonly syncTtlMs?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly openReadOnlySqlite?: ((filePath: string) => DatabaseSync) | undefined
}

export class ExternalHarnessCatalog {
  private readonly roots: ReadonlyArray<ExternalCatalogRoot>
  private readonly defaultCwd: string
  private readonly dbPath: string
  private readonly db: DatabaseSync
  private readonly activeWindowMs: number
  private readonly syncTtlMs: number
  private readonly getNowMs: () => number
  private readonly openReadOnlySqlite: (filePath: string) => DatabaseSync
  private readonly sqliteBusySources = new Set<string>()
  private closed = false
  private hasInitialSync = false
  private lastSyncAtMs = 0
  private dirtyFromWatch = false
  private watchers: Array<fs.FSWatcher> = []
  private watchDebounceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options?: ExternalHarnessCatalogOptions) {
    this.roots = defaultExternalCatalogRoots(options?.homeDir, options?.roots)
    this.defaultCwd = options?.defaultCwd ?? process.cwd()
    this.activeWindowMs = Math.max(250, options?.activeWindowMs ?? DEFAULT_ACTIVE_WRITER_WINDOW_MS)
    this.syncTtlMs = Math.max(0, options?.syncTtlMs ?? DEFAULT_SYNC_TTL_MS)
    this.getNowMs = options?.nowMs ?? (() => Date.now())
    this.openReadOnlySqlite =
      options?.openReadOnlySqlite ??
      ((filePath: string) => new DatabaseSync(filePath, { open: true, readOnly: true }))

    if (options?.dbPath === false) {
      this.dbPath = ":memory:"
    } else if (typeof options?.dbPath === "string" && options.dbPath.trim().length > 0) {
      this.dbPath = options.dbPath.trim()
    } else if (options?.homeDir !== undefined) {
      this.dbPath = resolveDefaultHarnessCatalogDbPath(options.homeDir)
    } else if (options?.roots !== undefined) {
      this.dbPath = ":memory:"
    } else {
      this.dbPath = resolveDefaultHarnessCatalogDbPath(os.homedir())
    }

    this.db = openCatalogSqliteDatabase(this.dbPath)
  }

  getDatabasePath(): string {
    return this.dbPath
  }

  private probeSqliteSourceBusy(filePath: string): boolean {
    if (!filePath) return false
    const resolved = path.resolve(filePath)
    let roDb: DatabaseSync | undefined
    try {
      roDb = this.openReadOnlySqlite(filePath)
      roDb.prepare(`SELECT count(*) AS c FROM sqlite_master`).get()
      this.sqliteBusySources.delete(resolved)
      return false
    } catch (err) {
      if (isSqliteBusyError(err)) {
        this.sqliteBusySources.add(resolved)
        return true
      }
      return false
    } finally {
      if (roDb) {
        try {
          roDb.close()
        } catch {
          // Ignore close error
        }
      }
    }
  }

  private loadAntigravityMetaMap(
    sourcePaths: ReadonlyArray<string>
  ): ReadonlyMap<string, AntigravityConversationMeta> {
    const idsByDir = new Map<string, Set<string>>()
    for (const sourcePath of sourcePaths) {
      const ctx = resolveAntigravityTranscriptContext(sourcePath)
      if (!ctx) continue
      let bucket = idsByDir.get(ctx.antigravityDir)
      if (!bucket) {
        bucket = new Set<string>()
        idsByDir.set(ctx.antigravityDir, bucket)
      }
      bucket.add(ctx.conversationId)
    }
    if (idsByDir.size === 0) return new Map()

    const out = new Map<string, AntigravityConversationMeta>()
    for (const [antigravityDir, idSet] of idsByDir) {
      const dbPath = path.join(antigravityDir, "conversation_summaries.db")
      if (!fs.existsSync(dbPath)) continue
      let roDb: DatabaseSync | undefined
      try {
        roDb = this.openReadOnlySqlite(dbPath)
        const colRows = roDb
          .prepare(`PRAGMA table_info(conversation_summaries)`)
          .all() as Array<{ name?: string }>
        const cols = new Set(colRows.map((r) => String(r.name ?? "").toLowerCase()))
        if (!cols.has("conversation_id")) continue

        const selectCols = ["conversation_id"]
        for (const col of ["title", "status", "not_fully_idle", "killed", "workspace_uris"]) {
          if (cols.has(col)) selectCols.push(col)
        }
        const ids = Array.from(idSet)
        const chunkSize = 200
        for (let offset = 0; offset < ids.length; offset += chunkSize) {
          const chunk = ids.slice(offset, offset + chunkSize)
          const placeholders = chunk.map(() => "?").join(", ")
          const rows = roDb
            .prepare(
              `SELECT ${selectCols.join(", ")} FROM conversation_summaries WHERE conversation_id IN (${placeholders})`
            )
            .all(...chunk) as Array<Record<string, unknown>>
          for (const row of rows) {
            const cid = typeof row["conversation_id"] === "string" ? row["conversation_id"].trim() : ""
            if (!cid) continue
            const rawTitle = typeof row["title"] === "string" ? row["title"].trim() : ""
            const title = rawTitle.length > 0 ? redactAtifContent(rawTitle).trim() : undefined
            const cwd = parseAntigravityWorkspaceUri(row["workspace_uris"])
            const killed = Number(row["killed"] ?? 0) === 1 || row["killed"] === true
            const status = typeof row["status"] === "string" ? row["status"].toUpperCase() : ""
            const notFullyIdle =
              Number(row["not_fully_idle"] ?? 0) === 1 || row["not_fully_idle"] === true
            const isActive =
              !killed &&
              (status === "CASCADE_RUN_STATUS_RUNNING" ||
                status.includes("RUNNING") ||
                notFullyIdle)
            out.set(`${antigravityDir}::${cid}`, {
              ...(title ? { title } : {}),
              ...(cwd ? { cwd } : {}),
              isActive
            })
          }
        }
      } catch {
        // Fail-soft if `conversation_summaries.db` is locked, missing, corrupt, or has an unexpected schema
      } finally {
        if (roDb) {
          try {
            roDb.close()
          } catch {
            // Ignore close error
          }
        }
      }
    }
    return out
  }

  private resolveControlModeForSource(
    harness: ExternalHarnessName,
    updatedAtMs: number,
    sourcePath: string,
    nowMs: number,
    agyMetaMap?: ReadonlyMap<string, AntigravityConversationMeta>
  ): ExternalCatalogControlMode {
    if (harness === "antigravity") {
      const ctx = resolveAntigravityTranscriptContext(sourcePath)
      if (ctx) {
        const meta = agyMetaMap?.get(`${ctx.antigravityDir}::${ctx.conversationId}`)
        if (meta?.isActive) {
          return "observed_active"
        }
        if (
          hasActiveAntigravityPresenceLock(
            ctx.antigravityDir,
            ctx.conversationId,
            nowMs,
            this.activeWindowMs
          )
        ) {
          return "observed_active"
        }
      }
    }
    return computeControlMode(updatedAtMs, sourcePath, nowMs, this.activeWindowMs)
  }

  private toSummary(
    row: CatalogSessionDbRow,
    nowMs: number,
    agyMetaMap?: ReadonlyMap<string, AntigravityConversationMeta>
  ): ExternalCatalogSessionSummary {
    const liveMtimeMs = probeLiveSourceMtimeMs(row.source_path)
    const effectiveUpdatedAtMs = Math.max(row.updated_at_ms, liveMtimeMs)
    const isBusySqlite =
      Boolean(row.source_path) && this.sqliteBusySources.has(path.resolve(row.source_path))
    const agyCtx =
      row.harness === "antigravity"
        ? resolveAntigravityTranscriptContext(row.source_path)
        : undefined
    const agyMeta = agyCtx
      ? agyMetaMap?.get(`${agyCtx.antigravityDir}::${agyCtx.conversationId}`)
      : undefined
    const controlMode: ExternalCatalogControlMode = isBusySqlite
      ? "observed_active"
      : this.resolveControlModeForSource(
          row.harness,
          effectiveUpdatedAtMs,
          row.source_path,
          nowMs,
          agyMetaMap
        )
    const title = agyMeta?.title || row.title
    const cwd = row.cwd || agyMeta?.cwd || this.defaultCwd
    return {
      catalogId: row.catalog_id,
      harness: row.harness,
      externalSessionId: row.external_session_id,
      title,
      cwd,
      model: row.model,
      updatedAt: new Date(effectiveUpdatedAtMs).toISOString(),
      updatedAtMs: effectiveUpdatedAtMs,
      turnCount: row.turn_count,
      messageCount: row.message_count,
      stepCount: row.step_count,
      controlMode,
      sourcePath: row.source_path
    }
  }

  private toDetail(
    row: CatalogSessionDbRow,
    nowMs: number,
    agyMetaMap?: ReadonlyMap<string, AntigravityConversationMeta>
  ): ExternalCatalogSessionDetail {
    let events: ReadonlyArray<ImportedTurnEventInput> = []
    try {
      const parsed = JSON.parse(row.events_tail_json) as unknown
      if (Array.isArray(parsed)) {
        events = parsed as ReadonlyArray<ImportedTurnEventInput>
      }
    } catch {
      events = []
    }
    return {
      ...this.toSummary(row, nowMs, agyMetaMap),
      events
    }
  }

  private persistSessionAndFts(input: {
    readonly catalogId: string
    readonly harness: ExternalHarnessName
    readonly externalSessionId: string
    readonly title: string
    readonly cwd: string
    readonly model: string
    readonly updatedAtMs: number
    readonly turnCount: number
    readonly messageCount: number
    readonly stepCount: number
    readonly controlMode: ExternalCatalogControlMode
    readonly eventsTail: ReadonlyArray<ImportedTurnEventInput>
    readonly sourcePath: string
  }): void {
    const snippet = buildSnippetText(input.title, input.cwd, input.eventsTail)
    const eventsJson = JSON.stringify(input.eventsTail.slice(-MAX_EVENTS_TAIL))
    this.db
      .prepare(
        `INSERT OR REPLACE INTO catalog_sessions (
          catalog_id, harness, external_session_id, title, cwd, model,
          updated_at_ms, turn_count, message_count, step_count,
          control_mode, events_tail_json, source_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.catalogId,
        input.harness,
        input.externalSessionId,
        input.title,
        input.cwd,
        input.model,
        input.updatedAtMs,
        input.turnCount,
        input.messageCount,
        input.stepCount,
        input.controlMode,
        eventsJson,
        input.sourcePath
      )
    this.db
      .prepare(`DELETE FROM catalog_sessions_fts WHERE catalog_id = ?`)
      .run(input.catalogId)
    this.db
      .prepare(
        `INSERT INTO catalog_sessions_fts (catalog_id, title, cwd, harness, snippet_text)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(input.catalogId, input.title, input.cwd, input.harness, snippet)
  }

  private upsertSourceCursor(input: {
    readonly sourceKey: string
    readonly harness: ExternalHarnessName
    readonly sourceKind: "jsonl" | "sqlite"
    readonly filePath: string
    readonly mtimeMs: number
    readonly byteSize: number
    readonly byteOffset: number
    readonly lastRowid: number
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO catalog_sources (
          source_key, harness, source_kind, file_path, mtime_ms, byte_size, byte_offset, last_rowid
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.sourceKey,
        input.harness,
        input.sourceKind,
        input.filePath,
        input.mtimeMs,
        input.byteSize,
        input.byteOffset,
        input.lastRowid
      )
  }

  private indexJsonlOrJsonSource(
    source: DiscoveredCatalogSource,
    nowMs: number,
    agyMetaMap?: ReadonlyMap<string, AntigravityConversationMeta>
  ): ReadonlyArray<CatalogUpdatedDelta> {
    const sourceKey = `jsonl:${source.harness}:${source.filePath}`
    const prevCursor = this.db
      .prepare(
        `SELECT source_key, mtime_ms, byte_size, byte_offset, last_rowid
         FROM catalog_sources WHERE source_key = ?`
      )
      .get(sourceKey) as CatalogSourceCursorRow | undefined

    const agyCtx =
      source.harness === "antigravity"
        ? resolveAntigravityTranscriptContext(source.filePath)
        : undefined
    const agyMeta = agyCtx
      ? agyMetaMap?.get(`${agyCtx.antigravityDir}::${agyCtx.conversationId}`)
      : undefined
    const catalogId = computeCatalogId(source.harness, source.filePath)

    if (
      prevCursor &&
      prevCursor.mtime_ms === source.mtimeMs &&
      prevCursor.byte_size === source.size
    ) {
      if (agyMeta?.title) {
        const existingRow = this.db
          .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
          .get(catalogId) as CatalogSessionDbRow | undefined
        if (existingRow && existingRow.title !== agyMeta.title) {
          const existingEvents = this.toDetail(existingRow, nowMs, agyMetaMap).events
          this.db.exec("BEGIN IMMEDIATE;")
          try {
            this.persistSessionAndFts({
              catalogId,
              harness: existingRow.harness,
              externalSessionId: existingRow.external_session_id,
              title: agyMeta.title,
              cwd: existingRow.cwd || agyMeta.cwd || this.defaultCwd,
              model: existingRow.model,
              updatedAtMs: existingRow.updated_at_ms,
              turnCount: existingRow.turn_count,
              messageCount: existingRow.message_count,
              stepCount: existingRow.step_count,
              controlMode: this.resolveControlModeForSource(
                existingRow.harness,
                existingRow.updated_at_ms,
                existingRow.source_path,
                nowMs,
                agyMetaMap
              ),
              eventsTail: existingEvents,
              sourcePath: existingRow.source_path
            })
            this.db.exec("COMMIT;")
          } catch (err) {
            this.db.exec("ROLLBACK;")
            throw err
          }
        }
      }
      return []
    }

    const isJsonl = source.filePath.toLowerCase().endsWith(".jsonl")
    const prevSession = isJsonl
      ? (this.db
          .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
          .get(catalogId) as CatalogSessionDbRow | undefined)
      : undefined

    // Incremental byte-offset append path for `.jsonl` transcripts
    if (
      isJsonl &&
      prevCursor &&
      prevSession &&
      prevCursor.byte_offset > 0 &&
      source.size >= prevCursor.byte_offset
    ) {
      if (source.size === prevCursor.byte_offset) {
        const syncedUpdatedAtMs = Math.floor(source.mtimeMs)
        const syncedControlMode = this.resolveControlModeForSource(
          source.harness,
          syncedUpdatedAtMs,
          source.filePath,
          nowMs,
          agyMetaMap
        )
        this.db
          .prepare(
            `UPDATE catalog_sessions
             SET updated_at_ms = ?, control_mode = ?
             WHERE catalog_id = ?`
          )
          .run(syncedUpdatedAtMs, syncedControlMode, catalogId)
        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "jsonl",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: source.size,
          byteOffset: prevCursor.byte_offset,
          lastRowid: 0
        })
        return []
      }
      const slice = readIncrementalUtf8Slice(
        source.filePath,
        prevCursor.byte_offset,
        source.size
      )
      if (!slice || slice.text.trim().length === 0) {
        // Active mid-line / torn write without trailing newline yet: advance updated_at_ms & control_mode
        // while preserving `prevCursor.byte_offset` so the full line is parsed once `\n` lands!
        const tornUpdatedAtMs = Math.floor(source.mtimeMs)
        const tornControlMode = this.resolveControlModeForSource(
          source.harness,
          tornUpdatedAtMs,
          source.filePath,
          nowMs,
          agyMetaMap
        )
        this.db
          .prepare(
            `UPDATE catalog_sessions
             SET updated_at_ms = ?, control_mode = ?
             WHERE catalog_id = ?`
          )
          .run(tornUpdatedAtMs, tornControlMode, catalogId)
        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "jsonl",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: prevCursor.byte_size,
          byteOffset: prevCursor.byte_offset,
          lastRowid: 0
        })
        const updatedTornRow = this.db
          .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
          .get(catalogId) as CatalogSessionDbRow | undefined
        return updatedTornRow && prevSession.control_mode !== tornControlMode
          ? [{ summary: this.toSummary(updatedTornRow, nowMs, agyMetaMap), deltaEvents: [] }]
          : []
      }

      const prevEvents = this.toDetail(prevSession, nowMs, agyMetaMap).events
      const convertedDelta = convertConversationImport(slice.text, {
        source: source.harness,
        redact: true,
        nowMs: Math.floor(source.mtimeMs)
      })
      const deltaEvents =
        convertedDelta.ok && convertedDelta.plan.events.length > 0
          ? convertedDelta.plan.events
          : parseJsonlDeltaLinesFallback(
              slice.text,
              prevEvents.length,
              prevSession.model,
              prevSession.cwd,
              Math.floor(source.mtimeMs)
            )

      const mergedEvents = [...prevEvents, ...deltaEvents].slice(-MAX_EVENTS_TAIL)
      const addedUserTurns = deltaEvents.filter((e) => e.kind === "user_message").length
      const addedMessages = deltaEvents.filter(
        (e) => e.kind === "user_message" || e.kind === "text_delta"
      ).length
      const updatedAtMs = Math.floor(source.mtimeMs)
      const controlMode = this.resolveControlModeForSource(
        source.harness,
        updatedAtMs,
        source.filePath,
        nowMs,
        agyMetaMap
      )

      this.db.exec("BEGIN IMMEDIATE;")
      try {
        this.persistSessionAndFts({
          catalogId,
          harness: source.harness,
          externalSessionId: prevSession.external_session_id,
          title: agyMeta?.title || prevSession.title,
          cwd: prevSession.cwd || agyMeta?.cwd || this.defaultCwd,
          model:
            convertedDelta.ok && convertedDelta.plan.model
              ? convertedDelta.plan.model
              : prevSession.model,
          updatedAtMs,
          turnCount: prevSession.turn_count + addedUserTurns,
          messageCount: prevSession.message_count + addedMessages,
          stepCount: prevSession.step_count + deltaEvents.length,
          controlMode,
          eventsTail: mergedEvents,
          sourcePath: source.filePath
        })
        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "jsonl",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: source.size,
          byteOffset: slice.nextByteOffset,
          lastRowid: 0
        })
        this.db.exec("COMMIT;")
      } catch (err) {
        this.db.exec("ROLLBACK;")
        throw err
      }

      const updatedRow = this.db
        .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
        .get(catalogId) as CatalogSessionDbRow | undefined
      return updatedRow
        ? [{ summary: this.toSummary(updatedRow, nowMs, agyMetaMap), deltaEvents }]
        : []
    }

    // Full initial parse (or file truncation reset)
    let rawContent: string
    let nextByteOffset = source.size
    if (isJsonl) {
      const slice = readIncrementalUtf8Slice(source.filePath, 0, source.size)
      if (!slice || slice.text.trim().length === 0) return []
      rawContent = slice.text
      nextByteOffset = slice.nextByteOffset
    } else {
      try {
        rawContent = fs.readFileSync(source.filePath, "utf8")
      } catch {
        return []
      }
    }

    const converted = convertConversationImport(rawContent, {
      source: source.harness,
      redact: true,
      nowMs: Math.floor(source.mtimeMs)
    })
    if (!converted.ok || converted.plan.events.length === 0) {
      this.upsertSourceCursor({
        sourceKey,
        harness: source.harness,
        sourceKind: "jsonl",
        filePath: source.filePath,
        mtimeMs: source.mtimeMs,
        byteSize: source.size,
        byteOffset: nextByteOffset,
        lastRowid: 0
      })
      return []
    }

    const plan = converted.plan
    const externalSessionId = isJsonl
      ? extractExternalSessionIdFromJsonl(
          rawContent.slice(0, 8_192),
          source.filePath,
          source.harness
        )
      : path.basename(source.filePath, path.extname(source.filePath))
    const updatedAtMs = Math.floor(source.mtimeMs)
    const controlMode = this.resolveControlModeForSource(
      source.harness,
      updatedAtMs,
      source.filePath,
      nowMs,
      agyMetaMap
    )
    const eventsTail = plan.events.slice(-MAX_EVENTS_TAIL)
    const title =
      agyMeta?.title || plan.title || path.basename(source.filePath, path.extname(source.filePath))
    const cwd =
      plan.workspace && plan.workspace.trim().length > 0
        ? plan.workspace
        : agyMeta?.cwd || this.defaultCwd
    const model = plan.model || source.harness

    this.db.exec("BEGIN IMMEDIATE;")
    try {
      this.persistSessionAndFts({
        catalogId,
        harness: source.harness,
        externalSessionId,
        title,
        cwd,
        model,
        updatedAtMs,
        turnCount: plan.importedTurns,
        messageCount: plan.importedMessages,
        stepCount: plan.stepCount,
        controlMode,
        eventsTail,
        sourcePath: source.filePath
      })
      this.upsertSourceCursor({
        sourceKey,
        harness: source.harness,
        sourceKind: "jsonl",
        filePath: source.filePath,
        mtimeMs: source.mtimeMs,
        byteSize: source.size,
        byteOffset: nextByteOffset,
        lastRowid: 0
      })
      this.db.exec("COMMIT;")
    } catch (err) {
      this.db.exec("ROLLBACK;")
      throw err
    }

    const updatedRow = this.db
      .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
      .get(catalogId) as CatalogSessionDbRow | undefined
    return updatedRow
      ? [{ summary: this.toSummary(updatedRow, nowMs, agyMetaMap), deltaEvents: eventsTail.slice(-12) }]
      : []
  }

  private indexSqliteSource(
    source: DiscoveredCatalogSource,
    nowMs: number
  ): ReadonlyArray<CatalogUpdatedDelta> {
    const sourceKey = `sqlite:${source.harness}:${source.filePath}`
    const prevCursor = this.db
      .prepare(
        `SELECT source_key, mtime_ms, byte_size, byte_offset, last_rowid
         FROM catalog_sources WHERE source_key = ?`
      )
      .get(sourceKey) as CatalogSourceCursorRow | undefined

    if (
      prevCursor &&
      prevCursor.mtime_ms === source.mtimeMs &&
      prevCursor.byte_size === source.size
    ) {
      return []
    }

    const resolvedSourcePath = path.resolve(source.filePath)
    let roDb: DatabaseSync | undefined
    try {
      roDb = this.openReadOnlySqlite(source.filePath)
      const tableRows = roDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
        .all() as Array<{ name?: string }>
      const tables = new Set(tableRows.map((r) => String(r.name ?? "").toLowerCase()))

      const sessionTable = tables.has("sessions")
        ? "sessions"
        : tables.has("session")
          ? "session"
          : tables.has("threads")
            ? "threads"
            : tables.has("conversations")
              ? "conversations"
              : undefined
      const msgTable = tables.has("messages")
        ? "messages"
        : tables.has("message")
          ? "message"
          : tables.has("turns")
            ? "turns"
            : tables.has("events")
              ? "events"
              : undefined

      if (!sessionTable || !msgTable) {
        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "sqlite",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: source.size,
          byteOffset: 0,
          lastRowid: prevCursor?.last_rowid ?? 0
        })
        return []
      }

      const startRowId = prevCursor?.last_rowid ?? 0
      const newMsgRows = roDb
        .prepare(`SELECT rowid AS _rowid, * FROM "${msgTable}" WHERE rowid > ? ORDER BY rowid ASC LIMIT 2000`)
        .all(startRowId) as Array<Record<string, unknown>>

      if (newMsgRows.length === 0 && prevCursor) {
        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "sqlite",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: source.size,
          byteOffset: 0,
          lastRowid: startRowId
        })
        return []
      }

      let maxRowId = startRowId
      const groupedBySession = new Map<string, Array<Record<string, unknown>>>()
      for (const m of newMsgRows) {
        const rid = Number(m["_rowid"] ?? 0)
        if (rid > maxRowId) maxRowId = rid
        const sid = String(
          m["session_id"] ?? m["sessionId"] ?? m["thread_id"] ?? m["conversation_id"] ?? "default"
        ).trim()
        if (!sid) continue
        let bucket = groupedBySession.get(sid)
        if (!bucket) {
          bucket = []
          groupedBySession.set(sid, bucket)
        }
        bucket.push(m)
      }

      const sessionMetaById = new Map<string, Record<string, unknown>>()
      const sessionRows = roDb
        .prepare(`SELECT * FROM "${sessionTable}" LIMIT 500`)
        .all() as Array<Record<string, unknown>>
      for (const s of sessionRows) {
        const sid = String(s["id"] ?? s["session_id"] ?? s["thread_id"] ?? "").trim()
        if (sid) sessionMetaById.set(sid, s)
      }

      const deltas: Array<CatalogUpdatedDelta> = []
      this.db.exec("BEGIN IMMEDIATE;")
      try {
        for (const [extSid, msgs] of groupedBySession) {
          const catalogId = computeCatalogId(source.harness, source.filePath, extSid)
          const prevSession = this.db
            .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
            .get(catalogId) as CatalogSessionDbRow | undefined
          const prevEvents = prevSession ? this.toDetail(prevSession, nowMs).events : []
          const meta = sessionMetaById.get(extSid)
          const cwd = String(
            meta?.["cwd"] ?? meta?.["directory"] ?? meta?.["workspace"] ?? prevSession?.cwd ?? this.defaultCwd
          ).trim() || this.defaultCwd
          const model = String(meta?.["model"] ?? prevSession?.model ?? source.harness).trim() || source.harness

          let seq = prevEvents.length
          const deltaEvents: Array<ImportedTurnEventInput> = []
          for (const m of msgs) {
            const role = String(m["role"] ?? m["kind"] ?? m["type"] ?? "assistant").toLowerCase()
            const rawText = String(m["content"] ?? m["text"] ?? m["data"] ?? "")
            if (!rawText.trim()) continue
            seq += 1
            deltaEvents.push(
              makeSyntheticTurnEvent({
                sequence: seq,
                kind: role.includes("user") ? "user_message" : "text_delta",
                text: rawText,
                model,
                workspace: cwd,
                createdAtMs: Math.floor(source.mtimeMs)
              })
            )
          }
          if (deltaEvents.length === 0) continue

          const mergedEvents = [...prevEvents, ...deltaEvents].slice(-MAX_EVENTS_TAIL)
          const firstUser = mergedEvents.find((e) => e.kind === "user_message")?.text
          const title = redactAtifContent(
            String(meta?.["title"] ?? prevSession?.title ?? firstUser?.slice(0, 72) ?? extSid)
          ).trim() || extSid
          const rawUpdated = Number(meta?.["updated_at_ms"] ?? meta?.["time_updated"] ?? 0)
          const updatedAtMs =
            Number.isFinite(rawUpdated) && rawUpdated > 1_000_000_000_000
              ? Math.floor(rawUpdated)
              : Math.floor(source.mtimeMs)
          const controlMode = computeControlMode(
            updatedAtMs,
            source.filePath,
            nowMs,
            this.activeWindowMs
          )
          const addedTurns = deltaEvents.filter((e) => e.kind === "user_message").length

          this.persistSessionAndFts({
            catalogId,
            harness: source.harness,
            externalSessionId: extSid,
            title,
            cwd,
            model,
            updatedAtMs,
            turnCount: (prevSession?.turn_count ?? 0) + Math.max(addedTurns, prevSession ? 0 : 1),
            messageCount: (prevSession?.message_count ?? 0) + deltaEvents.length,
            stepCount: (prevSession?.step_count ?? 0) + deltaEvents.length,
            controlMode,
            eventsTail: mergedEvents,
            sourcePath: source.filePath
          })
          const updatedRow = this.db
            .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
            .get(catalogId) as CatalogSessionDbRow | undefined
          if (updatedRow) {
            deltas.push({ summary: this.toSummary(updatedRow, nowMs), deltaEvents })
          }
        }

        this.upsertSourceCursor({
          sourceKey,
          harness: source.harness,
          sourceKind: "sqlite",
          filePath: source.filePath,
          mtimeMs: source.mtimeMs,
          byteSize: source.size,
          byteOffset: 0,
          lastRowid: maxRowId
        })
        this.db.exec("COMMIT;")
      } catch (err) {
        this.db.exec("ROLLBACK;")
        throw err
      }
      this.sqliteBusySources.delete(resolvedSourcePath)
      return deltas
    } catch (err) {
      if (isSqliteBusyError(err)) {
        this.sqliteBusySources.add(resolvedSourcePath)
        const busyUpdatedAtMs = Math.max(Math.floor(nowMs), Math.floor(source.mtimeMs))
        this.db
          .prepare(
            `UPDATE catalog_sessions
             SET control_mode = 'observed_active', updated_at_ms = ?
             WHERE source_path = ?`
          )
          .run(busyUpdatedAtMs, source.filePath)
        const affected = this.db
          .prepare(`SELECT * FROM catalog_sessions WHERE source_path = ?`)
          .all(source.filePath) as unknown as Array<CatalogSessionDbRow>
        return affected.map((row) => ({ summary: this.toSummary(row, nowMs), deltaEvents: [] }))
      }
      return []
    } finally {
      if (roDb) {
        try {
          roDb.close()
        } catch {
          // Ignore close error
        }
      }
    }
  }

  refresh(harnessFilter?: ExternalHarnessName): ReadonlyArray<CatalogUpdatedDelta> {
    if (this.closed) return []
    const nowMs = this.getNowMs()
    const deltas: Array<CatalogUpdatedDelta> = []

    for (const root of this.roots) {
      if (harnessFilter && root.harness !== harnessFilter) continue
      const sources = collectRecentSources(root.dir, root.harness, root.maxDepth ?? 4)
      const agyMetaMap =
        root.harness === "antigravity"
          ? this.loadAntigravityMetaMap(sources.map((s) => s.filePath))
          : undefined
      for (const src of sources) {
        const srcDeltas =
          src.sourceKind === "sqlite"
            ? this.indexSqliteSource(src, nowMs)
            : this.indexJsonlOrJsonSource(src, nowMs, agyMetaMap)
        for (const d of srcDeltas) {
          deltas.push(d)
        }
      }
    }

    hardenCatalogSqlitePermissions(this.dbPath)
    if (!harnessFilter) {
      this.hasInitialSync = true
      this.lastSyncAtMs = nowMs
      this.dirtyFromWatch = false
    }
    return deltas
  }

  private ensureFreshSync(): void {
    if (this.closed) return
    const nowMs = this.getNowMs()
    if (!this.hasInitialSync || this.dirtyFromWatch) {
      this.refresh()
      return
    }
    const effectiveTtl = this.watchers.length > 0 ? Math.max(this.syncTtlMs, 5_000) : this.syncTtlMs
    if (nowMs - this.lastSyncAtMs >= effectiveTtl) {
      this.refresh()
    }
  }

  listSessions(options?: {
    readonly harness?: ExternalHarnessName | undefined
    readonly query?: string | undefined
    readonly limit?: number | undefined
  }): ReadonlyArray<ExternalCatalogSessionSummary> {
    if (this.closed) return []
    this.ensureFreshSync()
    const nowMs = this.getNowMs()
    const maxItems = Math.min(200, Math.max(1, options?.limit ?? 60))
    const ftsExpr = options?.query ? buildFtsMatchExpression(options.query) : undefined

    let rows: Array<CatalogSessionDbRow>
    if (ftsExpr) {
      if (options?.harness) {
        rows = this.db
          .prepare(
            `SELECT s.*
             FROM catalog_sessions_fts f
             JOIN catalog_sessions s ON s.catalog_id = f.catalog_id
             WHERE catalog_sessions_fts MATCH ? AND s.harness = ?
             ORDER BY bm25(catalog_sessions_fts) ASC, s.updated_at_ms DESC
             LIMIT ?`
          )
          .all(ftsExpr, options.harness, maxItems) as unknown as Array<CatalogSessionDbRow>
      } else {
        rows = this.db
          .prepare(
            `SELECT s.*
             FROM catalog_sessions_fts f
             JOIN catalog_sessions s ON s.catalog_id = f.catalog_id
             WHERE catalog_sessions_fts MATCH ?
             ORDER BY bm25(catalog_sessions_fts) ASC, s.updated_at_ms DESC
             LIMIT ?`
          )
          .all(ftsExpr, maxItems) as unknown as Array<CatalogSessionDbRow>
      }
    } else if (options?.harness) {
      rows = this.db
        .prepare(
          `SELECT * FROM catalog_sessions
           WHERE harness = ?
           ORDER BY updated_at_ms DESC
           LIMIT ?`
        )
        .all(options.harness, maxItems) as unknown as Array<CatalogSessionDbRow>
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM catalog_sessions
           ORDER BY updated_at_ms DESC
           LIMIT ?`
        )
        .all(maxItems) as unknown as Array<CatalogSessionDbRow>
    }

    const agyPaths = rows
      .filter((row) => row.harness === "antigravity" && row.source_path)
      .map((row) => row.source_path)
    const agyMetaMap = agyPaths.length > 0 ? this.loadAntigravityMetaMap(agyPaths) : undefined
    return rows.map((row) => this.toSummary(row, nowMs, agyMetaMap))
  }

  getSession(catalogId: string): ExternalCatalogSessionDetail | undefined {
    if (this.closed) return undefined
    const nowMs = this.getNowMs()
    const existing = this.db
      .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
      .get(catalogId) as CatalogSessionDbRow | undefined

    if (existing && existing.source_path) {
      const agyMetaMap =
        existing.harness === "antigravity"
          ? this.loadAntigravityMetaMap([existing.source_path])
          : undefined
      const sourceKind = classifySourceFile(path.basename(existing.source_path), existing.harness)
      if (sourceKind) {
        const stat = statEffectiveSource(existing.source_path, sourceKind)
        if (stat) {
          const src: DiscoveredCatalogSource = {
            harness: existing.harness,
            sourceKind,
            filePath: existing.source_path,
            mtimeMs: stat.mtimeMs,
            size: stat.size
          }
          if (sourceKind === "sqlite") {
            this.probeSqliteSourceBusy(existing.source_path)
            this.indexSqliteSource(src, nowMs)
          } else {
            this.indexJsonlOrJsonSource(src, nowMs, agyMetaMap)
          }
        }
      }
      const refreshed = this.db
        .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
        .get(catalogId) as CatalogSessionDbRow | undefined
      return refreshed ? this.toDetail(refreshed, nowMs, agyMetaMap) : undefined
    }

    this.ensureFreshSync()
    const afterSync = this.db
      .prepare(`SELECT * FROM catalog_sessions WHERE catalog_id = ?`)
      .get(catalogId) as CatalogSessionDbRow | undefined
    if (!afterSync) return undefined
    const agyMetaMap =
      afterSync.harness === "antigravity" && afterSync.source_path
        ? this.loadAntigravityMetaMap([afterSync.source_path])
        : undefined
    return this.toDetail(afterSync, nowMs, agyMetaMap)
  }

  startWatching(
    feed: EventFeedShape,
    options?: { readonly debounceMs?: number | undefined }
  ): void {
    this.stopWatching()
    if (this.closed || this.roots.length === 0) return

    const debounceMs = Math.max(15, options?.debounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS)
    const flushChanges = (): void => {
      this.watchDebounceTimer = undefined
      if (this.closed) return
      const deltas = this.refresh()
      const nowMs = this.getNowMs()
      for (const delta of deltas) {
        feed.publishSync(
          {
            type: "catalog.updated",
            directory: delta.summary.cwd,
            data: {
              catalogId: delta.summary.catalogId,
              harness: delta.summary.harness,
              externalSessionId: delta.summary.externalSessionId,
              title: delta.summary.title,
              cwd: delta.summary.cwd,
              model: delta.summary.model,
              controlMode: delta.summary.controlMode,
              updatedAt: delta.summary.updatedAt,
              updatedAtMs: delta.summary.updatedAtMs,
              turnCount: delta.summary.turnCount,
              messageCount: delta.summary.messageCount,
              stepCount: delta.summary.stepCount,
              deltaEvents: delta.deltaEvents
            }
          },
          nowMs
        )
      }
    }

    const scheduleFlush = (): void => {
      this.dirtyFromWatch = true
      if (this.watchDebounceTimer !== undefined) {
        clearTimeout(this.watchDebounceTimer)
      }
      this.watchDebounceTimer = setTimeout(flushChanges, debounceMs)
      this.watchDebounceTimer.unref?.()
    }

    const supportsRecursiveWatch =
      process.platform === "darwin" || process.platform === "win32"

    for (const root of this.roots) {
      if (!fs.existsSync(root.dir)) continue
      if (supportsRecursiveWatch) {
        try {
          const watcher = fs.watch(root.dir, { persistent: false, recursive: true }, () => {
            scheduleFlush()
          })
          watcher.on("error", () => undefined)
          this.watchers.push(watcher)
          continue
        } catch {
          // Fall back to bounded non-recursive directory watches
        }
      }
      const watchDirs = (dir: string, depth: number): void => {
        if (depth > (root.maxDepth ?? 4) || this.watchers.length >= 128) return
        try {
          const watcher = fs.watch(dir, { persistent: false }, () => {
            scheduleFlush()
          })
          watcher.on("error", () => undefined)
          this.watchers.push(watcher)
          const entries = fs.readdirSync(dir, { withFileTypes: true })
          for (const ent of entries) {
            if (!ent.isDirectory() || ent.name === "node_modules" || ent.name === ".git") continue
            watchDirs(path.join(dir, ent.name), depth + 1)
          }
        } catch {
          // Ignore unwatchable directory
        }
      }
      watchDirs(root.dir, 0)
    }

    // Catch any write that landed while OS FSEvents stream was asynchronously arming
    if (this.watchers.length > 0) {
      scheduleFlush()
    }
  }

  stopWatching(): void {
    if (this.watchDebounceTimer !== undefined) {
      clearTimeout(this.watchDebounceTimer)
      this.watchDebounceTimer = undefined
    }
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        // Ignore close errors
      }
    }
    this.watchers = []
  }

  close(): void {
    this.stopWatching()
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // Ignore close errors
    }
  }
}

export function buildCatalogContinuationPrompt(
  detail: ExternalCatalogSessionDetail,
  userFollowUpPrompt?: string
): string {
  const recentLines: Array<string> = []
  const slice = detail.events.slice(-24)
  for (const ev of slice) {
    if (ev.kind === "user_message" && ev.text.trim().length > 0) {
      recentLines.push(`User: ${ev.text.trim().slice(0, 1200)}`)
    } else if (ev.kind === "text_delta" && ev.text.trim().length > 0) {
      recentLines.push(`Assistant: ${ev.text.trim().slice(0, 1200)}`)
    } else if (ev.kind === "tool_call" && ev.toolName) {
      recentLines.push(`Tool (${ev.toolName}): ${(ev.toolArgs || "").slice(0, 300)}`)
    }
  }
  const followUp =
    userFollowUpPrompt && userFollowUpPrompt.trim().length > 0
      ? userFollowUpPrompt.trim()
      : "Continue from this session state and summarize what is ready or needs next action."

  return [
    `<conversation_handoff source_harness="${detail.harness}" catalog_id="${detail.catalogId}" cwd="${detail.cwd}">`,
    `Title: ${detail.title}`,
    ...recentLines,
    "</conversation_handoff>",
    "",
    followUp
  ].join("\n")
}
