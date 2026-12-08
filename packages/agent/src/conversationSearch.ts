// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Local SQLite FTS5 Cross-Session Conversation Search & Sanitized `.jsonl` Transcript Mirrors (`#14256`).
 *
 * Maintains:
 *   1. `~/.openagents/search/conversations.db` (WAL-mode SQLite + `FTS5` `unicode61 remove_diacritics 2`,
 *      `prefix = '2 3'`) incrementally indexing both `'local'` OpenCode sessions and `'cloud'`
 *      Convex-synced conversations only when `content_fingerprint` changes.
 *   2. Atomic (`0600`) sanitized `.jsonl` transcript mirrors at
 *      `~/.openagents/projects/<workspaceSlug>/transcripts/<conversationId>.jsonl`
 *      (and `subagents/<subagentId>.jsonl`) with zero system prompts, zero thought signatures,
 *      zero raw base64 media, and zero secret/token leakage.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { readAgentEnvString } from "./agentEnvConfig.ts"
import { isLocalEncryptedField, openLocalField, sealLocalField } from "./localFieldCipher.ts"
import { sanitizeArtifactSegment } from "./sessionArtifacts.ts"

export const SEARCH_CONVERSATIONS_TOOL_NAME = "search_conversations"

export const resolveOpenAgentsSearchDbPath = (overridePath?: string): string => {
  const explicit = overridePath?.trim() || readAgentEnvString("OA_SEARCH_DB_PATH")
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  return path.join(os.homedir(), ".openagents", "search", "conversations.db")
}

export const resolveOpenAgentsProjectsRoot = (overrideDir?: string): string => {
  const explicit = overrideDir?.trim() || readAgentEnvString("OA_PROJECTS_DIR")
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  return path.join(os.homedir(), ".openagents", "projects")
}

export const computeWorkspaceProjectSlug = (workspaceRoot: string): string => {
  let resolved = path.resolve(workspaceRoot || ".")
  try {
    resolved = fs.realpathSync(resolved)
  } catch (err) {
    recordNonFatalError("conversationSearch", err, "realpath-workspace-root")
  }
  const base = sanitizeArtifactSegment(path.basename(resolved) || "workspace", "workspace")
  const shortHash = crypto.createHash("sha256").update(resolved).digest("hex").slice(0, 10)
  return `${base}-${shortHash}`
}

export const resolveProjectTranscriptsDir = (
  workspaceRoot: string,
  projectsRoot?: string
): string =>
  path.join(
    resolveOpenAgentsProjectsRoot(projectsRoot),
    computeWorkspaceProjectSlug(workspaceRoot),
    "transcripts"
  )

const SECRET_REDACTION_RES: ReadonlyArray<RegExp> = [
  /\bsk-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[bpaors]-[A-Za-z0-9-]{12,}\b/g,
  /\bnsec1[02-9ac-hj-np-z]{20,}\b/g,
  /\boa_(?:at|agent|rt|sk)_[A-Za-z0-9._-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g
]

const DATA_URI_MEDIA_RE = /data:(?:image|audio|video|application\/octet-stream|application\/pdf)[^"'\s)]*;base64,[A-Za-z0-9+/=\s]{32,}/gi
const LONG_RAW_BASE64_RE = /\b[A-Za-z0-9+/]{180,}={0,2}\b/g

/**
 * Scrubs secrets/tokens, PEM keys, data-URI media, and raw base64 blobs from transcript text.
 */
export const sanitizeTranscriptText = (raw: string): string => {
  if (!raw) return ""
  let out = raw.replace(DATA_URI_MEDIA_RE, "[omitted-base64-media]")
  for (const re of SECRET_REDACTION_RES) {
    out = out.replace(re, "[REDACTED_SECRET]")
  }
  out = out.replace(LONG_RAW_BASE64_RE, (candidate) => {
    // Only redact high-variety base64 blobs (skip plain repeated ASCII padding like 'xxxx...' in logs).
    const hasMixed = /[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /[0-9+/=]/.test(candidate)
    return hasMixed ? "[omitted-base64-blob]" : candidate
  })
  return out
}

export interface TranscriptMirrorEntry {
  readonly role: "user" | "assistant" | "tool" | "system"
  readonly text?: string | undefined
  readonly toolCalls?: ReadonlyArray<{
    readonly name: string
    readonly arguments?: unknown
  }> | undefined
  readonly toolName?: string | undefined
  readonly isError?: boolean | undefined
  readonly timestampMs?: number | undefined
  // Extra fields (e.g. raw base64 attachments, thought_signature, system prompts) are stripped!
  readonly [extra: string]: unknown
}

/**
 * Converts raw OpenCode `session.context` items into `TranscriptMirrorEntry[]`,
 * omitting `system`, `reasoning`, `thought_signature`, and raw file/image attachments.
 */
export const parseOpenCodeContextToMirrorEntries = (
  items: ReadonlyArray<unknown>
): Array<TranscriptMirrorEntry> => {
  const entries: Array<TranscriptMirrorEntry> = []
  for (const raw of items) {
    if (typeof raw !== "object" || raw === null) continue
    const rec = raw as Record<string, unknown>
    const kind =
      typeof rec["type"] === "string"
        ? rec["type"]
        : typeof rec["role"] === "string"
          ? rec["role"]
          : ""
    const timeRec =
      typeof rec["time"] === "object" && rec["time"] !== null
        ? (rec["time"] as Record<string, unknown>)
        : null
    const ts =
      typeof timeRec?.["created"] === "number" && Number.isFinite(timeRec["created"])
        ? Number(timeRec["created"])
        : Date.now()

    if (kind === "user") {
      const texts: Array<string> = []
      if (typeof rec["text"] === "string") texts.push(rec["text"])
      if (typeof rec["content"] === "string") texts.push(rec["content"])
      else if (Array.isArray(rec["content"])) {
        for (const p of rec["content"]) {
          if (typeof p === "object" && p !== null) {
            const pr = p as Record<string, unknown>
            if (pr["type"] === "text" && typeof pr["text"] === "string") {
              texts.push(pr["text"])
            }
          }
        }
      }
      entries.push({ role: "user", text: texts.join("\n"), timestampMs: ts })
      continue
    }

    if (kind === "assistant") {
      const texts: Array<string> = []
      const calls: Array<{ readonly name: string; readonly arguments?: unknown }> = []
      const toolResultsInline: Array<TranscriptMirrorEntry> = []
      if (typeof rec["text"] === "string") texts.push(rec["text"])
      const parts = Array.isArray(rec["content"])
        ? rec["content"]
        : Array.isArray(rec["parts"])
          ? rec["parts"]
          : []
      for (const p of parts) {
        if (typeof p !== "object" || p === null) continue
        const pr = p as Record<string, unknown>
        const pType = typeof pr["type"] === "string" ? pr["type"] : ""
        if (pType === "text" && typeof pr["text"] === "string") {
          texts.push(pr["text"])
        } else if (pType === "tool-call" || pType === "tool") {
          const name = typeof pr["name"] === "string" ? pr["name"] : "tool"
          calls.push({ name, arguments: pr["input"] ?? pr["args"] })
        } else if (pType === "tool-result") {
          const name = typeof pr["name"] === "string" ? pr["name"] : "tool"
          const resObj = pr["result"]
          let resText = ""
          let isErr = false
          if (typeof resObj === "string") resText = resObj
          else if (typeof resObj === "object" && resObj !== null) {
            const rr = resObj as Record<string, unknown>
            isErr = rr["type"] === "error"
            if (typeof rr["value"] === "string") resText = rr["value"]
            else if (rr["value"] !== undefined) resText = JSON.stringify(rr["value"])
          }
          toolResultsInline.push({
            role: "tool",
            toolName: name,
            text: resText,
            isError: isErr,
            timestampMs: ts
          })
        }
      }
      entries.push({
        role: "assistant",
        text: texts.join("\n"),
        ...(calls.length > 0 ? { toolCalls: calls } : {}),
        timestampMs: ts
      })
      for (const tr of toolResultsInline) entries.push(tr)
      continue
    }

    if (kind === "tool") {
      const parts = Array.isArray(rec["content"]) ? rec["content"] : []
      for (const p of parts) {
        if (typeof p !== "object" || p === null) continue
        const pr = p as Record<string, unknown>
        if (pr["type"] !== "tool-result") continue
        const name = typeof pr["name"] === "string" ? pr["name"] : "tool"
        const resObj = pr["result"]
        let resText = ""
        let isErr = false
        if (typeof resObj === "string") resText = resObj
        else if (typeof resObj === "object" && resObj !== null) {
          const rr = resObj as Record<string, unknown>
          isErr = rr["type"] === "error"
          if (typeof rr["value"] === "string") resText = rr["value"]
          else if (rr["value"] !== undefined) resText = JSON.stringify(rr["value"])
        }
        entries.push({
          role: "tool",
          toolName: name,
          text: resText,
          isError: isErr,
          timestampMs: ts
        })
      }
    }
  }
  return entries
}

export interface SanitizedJsonlRow {
  readonly seq: number
  readonly role: "user" | "assistant" | "tool"
  readonly text: string
  readonly toolCalls?: ReadonlyArray<{ readonly name: string; readonly argsSummary: string }> | undefined
  readonly toolName?: string | undefined
  readonly isError?: boolean | undefined
  readonly timestampMs: number
}

export const sanitizeTranscriptEntries = (
  entries: ReadonlyArray<TranscriptMirrorEntry>
): ReadonlyArray<SanitizedJsonlRow> => {
  const out: Array<SanitizedJsonlRow> = []
  let seq = 0

  for (const entry of entries) {
    // Never export system prompts into transcript mirrors (#14256).
    if (entry.role === "system") continue
    if (entry.role !== "user" && entry.role !== "assistant" && entry.role !== "tool") continue

    const cleanText = sanitizeTranscriptText(typeof entry.text === "string" ? entry.text : "")
    let cleanCalls: Array<{ readonly name: string; readonly argsSummary: string }> | undefined
    if (entry.role === "assistant" && Array.isArray(entry.toolCalls) && entry.toolCalls.length > 0) {
      cleanCalls = entry.toolCalls.map((tc) => {
        let rawArgs = ""
        try {
          rawArgs =
            typeof tc.arguments === "string"
              ? tc.arguments
              : JSON.stringify(tc.arguments ?? {})
        } catch {
          rawArgs = "{}"
        }
        return {
          name: tc.name,
          argsSummary: sanitizeTranscriptText(rawArgs).slice(0, 600)
        }
      })
    }

    if (!cleanText && (!cleanCalls || cleanCalls.length === 0)) continue
    seq += 1
    out.push({
      seq,
      role: entry.role,
      text: cleanText,
      ...(cleanCalls && cleanCalls.length > 0 ? { toolCalls: cleanCalls } : {}),
      ...(entry.role === "tool" && entry.toolName ? { toolName: entry.toolName } : {}),
      ...(entry.role === "tool" && entry.isError !== undefined ? { isError: entry.isError } : {}),
      timestampMs: entry.timestampMs ?? Date.now()
    })
  }
  return out
}

let mirrorTmpSeq = 0

const writeFileAtomically0600 = (targetPath: string, content: string): void => {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dir, 0o700)
    } catch (err) {
      recordNonFatalError("conversationSearch", err, "chmod-mirror-dir")
    }
  }
  mirrorTmpSeq = (mirrorTmpSeq + 1) % 1_000_000
  const tmpPath = `${targetPath}.tmp.${process.pid}.${mirrorTmpSeq}`
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, 0o600)
    } catch (err) {
      recordNonFatalError("conversationSearch", err, "chmod-mirror-tmp")
    }
  }
  fs.renameSync(tmpPath, targetPath)
}

const transcriptMirrorAad = (transcriptPath: string, seq: number): string =>
  `transcripts.jsonl\0${path.basename(transcriptPath)}\0${seq}`

const sealTranscriptRow = (
  row: SanitizedJsonlRow,
  transcriptPath: string,
  key: Uint8Array
): SanitizedJsonlRow => {
  const aad = transcriptMirrorAad(transcriptPath, row.seq)
  return {
    ...row,
    text: sealLocalField(key, aad, row.text),
    ...(row.toolCalls && row.toolCalls.length > 0
      ? {
          toolCalls: row.toolCalls.map((tc) => ({
            name: sealLocalField(key, aad, tc.name),
            argsSummary: sealLocalField(key, aad, tc.argsSummary)
          }))
        }
      : {}),
    ...(row.toolName !== undefined
      ? { toolName: sealLocalField(key, aad, row.toolName) }
      : {})
  }
}

const openTranscriptString = (
  raw: string,
  aad: string,
  key: Uint8Array | undefined
): string => {
  if (!isLocalEncryptedField(raw)) return raw
  if (!key) {
    throw new Error("Encrypted transcript mirror requires localEncryptionKey")
  }
  return openLocalField(key, aad, raw)
}

/**
 * Atomically writes a sanitized turn-by-turn `.jsonl` transcript mirror for a main
 * conversation (`transcripts/<conversationId>.jsonl`) or child subagent
 * (`transcripts/subagents/<subagentId>.jsonl`).
 *
 * When `localEncryptionKey` is provided, sensitive row fields (`text`, `toolName`,
 * `toolCalls`) are encrypted at rest with `oa_loc1:` AES-256-GCM before hitting disk.
 */
export const writeSanitizedTranscriptMirror = (opts: {
  readonly workspaceRoot: string
  readonly conversationId: string
  readonly subagentId?: string | undefined
  readonly entries: ReadonlyArray<TranscriptMirrorEntry>
  readonly projectsRoot?: string | undefined
  readonly localEncryptionKey?: Uint8Array | undefined
}): { readonly transcriptPath: string; readonly rows: ReadonlyArray<SanitizedJsonlRow>; readonly bodyText: string } => {
  const baseDir = resolveProjectTranscriptsDir(opts.workspaceRoot, opts.projectsRoot)
  const transcriptPath = opts.subagentId
    ? path.join(baseDir, "subagents", `${sanitizeArtifactSegment(opts.subagentId, "subagent")}.jsonl`)
    : path.join(baseDir, `${sanitizeArtifactSegment(opts.conversationId, "conversation")}.jsonl`)

  const rows = sanitizeTranscriptEntries(opts.entries)
  const persistedRows = opts.localEncryptionKey
    ? rows.map((r) => sealTranscriptRow(r, transcriptPath, opts.localEncryptionKey!))
    : rows
  const jsonl =
    persistedRows.map((r) => JSON.stringify(r)).join("\n") +
    (persistedRows.length > 0 ? "\n" : "")
  writeFileAtomically0600(transcriptPath, jsonl)

  const bodyText = rows
    .map((r) => {
      const callsText = r.toolCalls?.map((c) => `${c.name} ${c.argsSummary}`).join(" ") ?? ""
      return [r.text, callsText].filter(Boolean).join(" ")
    })
    .join("\n")

  return { transcriptPath, rows, bodyText }
}

/**
 * Reads a sanitized `.jsonl` transcript mirror from disk, transparently decrypting
 * `oa_loc1:` encrypted entries when `localEncryptionKey` is supplied and hydrating
 * legacy plaintext `.jsonl` lines seamlessly.
 */
export const readSanitizedTranscriptMirror = (
  transcriptPath: string,
  opts?: { readonly localEncryptionKey?: Uint8Array | undefined }
): ReadonlyArray<SanitizedJsonlRow> => {
  if (!fs.existsSync(transcriptPath)) return []
  const raw = fs.readFileSync(transcriptPath, "utf8")
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
  const key = opts?.localEncryptionKey
  const out: Array<SanitizedJsonlRow> = []
  for (const line of lines) {
    const rec = JSON.parse(line) as Record<string, unknown>
    const seq = Number(rec["seq"] ?? 0)
    const aad = transcriptMirrorAad(transcriptPath, seq)
    const roleRaw = rec["role"]
    if (roleRaw !== "user" && roleRaw !== "assistant" && roleRaw !== "tool") continue
    const text = openTranscriptString(String(rec["text"] ?? ""), aad, key)
    const rawToolCalls = Array.isArray(rec["toolCalls"]) ? rec["toolCalls"] : undefined
    const toolCalls = rawToolCalls
      ? rawToolCalls
          .filter((tc): tc is Record<string, unknown> => typeof tc === "object" && tc !== null)
          .map((tc) => ({
            name: openTranscriptString(String(tc["name"] ?? ""), aad, key),
            argsSummary: openTranscriptString(String(tc["argsSummary"] ?? ""), aad, key)
          }))
      : undefined
    const toolName =
      typeof rec["toolName"] === "string"
        ? openTranscriptString(rec["toolName"], aad, key)
        : undefined
    out.push({
      seq,
      role: roleRaw,
      text,
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      ...(toolName !== undefined ? { toolName } : {}),
      ...(typeof rec["isError"] === "boolean" ? { isError: rec["isError"] } : {}),
      timestampMs: Number(rec["timestampMs"] ?? 0)
    })
  }
  return out
}

export type ConversationIndexSource = "local" | "cloud"

export interface IndexConversationInput {
  readonly id: string
  readonly source: ConversationIndexSource
  readonly workspaceRoot: string
  readonly title: string
  readonly branch?: string | undefined
  readonly body: string
  readonly transcriptPath?: string | undefined
  readonly updatedAt?: number | undefined
  readonly isSubagent?: boolean | undefined
  readonly parentConversationId?: string | undefined
}

export interface ConversationSearchHit {
  readonly conversationId: string
  readonly source: ConversationIndexSource
  readonly workspaceRoot: string
  readonly title: string
  readonly branch: string
  readonly transcriptPath: string
  readonly updatedAt: number
  readonly snippet: string
  readonly rank: number
  readonly isSubagent?: boolean | undefined
  readonly parentConversationId?: string | undefined
}

export interface SearchConversationsInput {
  readonly query: string
  readonly workspaceRoot?: string | undefined
  readonly scope?: "workspace" | "all" | undefined
  readonly source?: ConversationIndexSource | "all" | undefined
  readonly limit?: number | undefined
  /** Include child subagent & external delegate (`ext_agy_*`, `ext_claude_*`, `sub-*`) transcripts (default `false`, `#47191`). */
  readonly includeSubagents?: boolean | undefined
}

const SUBAGENT_ID_PREFIX_RE = /^(?:sub[-_]|ses_sub[-_]|ext_agy_|ext-agy-|ext_claude_|ext-claude_)/i
const SUBAGENT_PATH_SEGMENT_RE = /(?:^|[/\\])subagents[/\\][^/\\]+\.jsonl$/i

/**
 * Classifies whether a conversation or transcript belongs to a child subagent or external
 * delegate (`isSubagent`, `parentConversationId`, `subagents/*.jsonl`, `sub-*`, `ext_agy_*`, `ext_claude_*`).
 */
export const isSubagentOrDelegateConversation = (input: {
  readonly id: string
  readonly isSubagent?: boolean | undefined
  readonly parentConversationId?: string | null | undefined
  readonly transcriptPath?: string | undefined
}): boolean => {
  if (input.isSubagent === true) return true
  if (typeof input.parentConversationId === "string" && input.parentConversationId.trim().length > 0) {
    return true
  }
  const cleanId = input.id.trim()
  if (SUBAGENT_ID_PREFIX_RE.test(cleanId)) return true
  const cleanPath = (input.transcriptPath ?? "").trim()
  if (cleanPath.length > 0 && SUBAGENT_PATH_SEGMENT_RE.test(cleanPath)) return true
  return false
}

export interface SearchConversationsOutput {
  readonly query: string
  readonly normalizedFtsQuery: string
  readonly elapsedMs: number
  readonly count: number
  readonly results: ReadonlyArray<ConversationSearchHit>
}

export const computeConversationFingerprint = (input: {
  readonly title: string
  readonly branch: string
  readonly body: string
  readonly transcriptPath: string
  readonly isSubagent?: boolean | undefined
  readonly parentConversationId?: string | undefined
}): string =>
  crypto
    .createHash("sha256")
    .update(
      `${input.title}\0${input.branch}\0${input.transcriptPath}\0${input.isSubagent ? "1" : "0"}\0${input.parentConversationId ?? ""}\0${input.body}`
    )
    .digest("hex")

/**
 * Normalizes arbitrary natural-language / identifier search terms into a safe FTS5
 * boolean `AND` prefix query (never throwing on `-`, `/`, `:`, `.`, or quotes).
 */
export const normalizeFts5AndQuery = (rawQuery: string): string => {
  const tokens = rawQuery
    .trim()
    .split(/[^A-Za-z0-9_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 8)
  if (tokens.length === 0) return ""
  return tokens.map((tok) => `"${tok.replace(/"/g, '""')}"*`).join(" AND ")
}

export class ConversationSearchIndex {
  readonly dbPath: string
  private readonly db: DatabaseSync
  private closed = false

  constructor(dbPath?: string) {
    this.dbPath = resolveOpenAgentsSearchDbPath(dbPath)
    if (this.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(this.dbPath)
    this.initSchema()
    this.hardenPermissions()
  }

  private hardenPermissions(): void {
    if (this.dbPath === ":memory:" || process.platform === "win32") return
    try {
      fs.chmodSync(path.dirname(this.dbPath), 0o700)
    } catch (err) {
      recordNonFatalError("conversationSearch", err, "chmod-db-dir")
    }
    for (const candidate of [this.dbPath, `${this.dbPath}-wal`, `${this.dbPath}-shm`]) {
      try {
        if (fs.existsSync(candidate)) {
          fs.chmodSync(candidate, 0o600)
        }
      } catch (err) {
        recordNonFatalError("conversationSearch", err, "chmod-db-file")
      }
    }
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS conversations (
        fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL CHECK (source IN ('local', 'cloud')),
        workspace_root TEXT NOT NULL,
        title TEXT NOT NULL,
        branch TEXT NOT NULL DEFAULT '',
        transcript_path TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        content_fingerprint TEXT NOT NULL,
        reindex_count INTEGER NOT NULL DEFAULT 1,
        is_subagent INTEGER NOT NULL DEFAULT 0,
        parent_conversation_id TEXT NOT NULL DEFAULT ''
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_workspace_updated
        ON conversations(workspace_root, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS conversation_fts USING fts5(
        title,
        body,
        branch,
        tokenize = 'unicode61 remove_diacritics 2',
        prefix = '2 3'
      );
    `)

    // Idempotent column migration for existing `conversations.db` files created prior to Wave T3-N3 (#47191).
    const cols = this.db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>
    const colNames = new Set(cols.map((c) => c.name))
    if (!colNames.has("is_subagent")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN is_subagent INTEGER NOT NULL DEFAULT 0")
    }
    if (!colNames.has("parent_conversation_id")) {
      this.db.exec(
        "ALTER TABLE conversations ADD COLUMN parent_conversation_id TEXT NOT NULL DEFAULT ''"
      )
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_conversations_subagent_updated
        ON conversations(is_subagent, updated_at DESC);
      UPDATE conversations
         SET is_subagent = 1
       WHERE is_subagent = 0
         AND (
           parent_conversation_id != ''
           OR id LIKE 'sub-%'
           OR id LIKE 'sub_%'
           OR id LIKE 'ses_sub_%'
           OR id LIKE 'ext_agy_%'
           OR id LIKE 'ext-agy-%'
           OR id LIKE 'ext_claude_%'
           OR id LIKE 'ext-claude-%'
           OR transcript_path LIKE '%/subagents/%.jsonl'
           OR transcript_path LIKE '%\\subagents\\%.jsonl'
         );
    `)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  /**
   * Reconciles one conversation into `conversations` + `conversation_fts`, skipping
   * FTS5 writes completely when `content_fingerprint` is unchanged.
   */
  upsertConversation(input: IndexConversationInput): {
    readonly reindexed: boolean
    readonly contentFingerprint: string
    readonly reindexCount: number
  } {
    const cleanTitle = sanitizeTranscriptText(input.title.trim() || "Untitled conversation")
    const cleanBranch = (input.branch ?? "").trim()
    const cleanBody = sanitizeTranscriptText(input.body)
    const transcriptPath = (input.transcriptPath ?? "").trim()
    const updatedAt = input.updatedAt ?? Date.now()
    const workspaceRoot = path.resolve(input.workspaceRoot || ".")
    const parentConversationId = (input.parentConversationId ?? "").trim()
    const isSubagentFlag = isSubagentOrDelegateConversation({
      id: input.id,
      isSubagent: input.isSubagent,
      parentConversationId,
      transcriptPath
    })
      ? 1
      : 0

    const contentFingerprint = computeConversationFingerprint({
      title: cleanTitle,
      branch: cleanBranch,
      body: cleanBody,
      transcriptPath,
      isSubagent: isSubagentFlag === 1,
      parentConversationId
    })

    const existing = this.db
      .prepare(
        "SELECT fts_rowid, content_fingerprint, reindex_count FROM conversations WHERE id = ?"
      )
      .get(input.id) as
      | { fts_rowid: number; content_fingerprint: string; reindex_count: number }
      | undefined

    if (existing && existing.content_fingerprint === contentFingerprint) {
      return {
        reindexed: false,
        contentFingerprint,
        reindexCount: Number(existing.reindex_count)
      }
    }

    this.db.exec("BEGIN IMMEDIATE")
    try {
      if (existing) {
        const nextCount = Number(existing.reindex_count) + 1
        this.db
          .prepare(
            `UPDATE conversations
                SET source = ?,
                    workspace_root = ?,
                    title = ?,
                    branch = ?,
                    transcript_path = ?,
                    updated_at = ?,
                    content_fingerprint = ?,
                    reindex_count = ?,
                    is_subagent = ?,
                    parent_conversation_id = ?
              WHERE fts_rowid = ?`
          )
          .run(
            input.source,
            workspaceRoot,
            cleanTitle,
            cleanBranch,
            transcriptPath,
            updatedAt,
            contentFingerprint,
            nextCount,
            isSubagentFlag,
            parentConversationId,
            existing.fts_rowid
          )
        this.db.prepare("DELETE FROM conversation_fts WHERE rowid = ?").run(existing.fts_rowid)
        this.db
          .prepare("INSERT INTO conversation_fts (rowid, title, body, branch) VALUES (?, ?, ?, ?)")
          .run(existing.fts_rowid, cleanTitle, cleanBody, cleanBranch)
        this.db.exec("COMMIT")
        return { reindexed: true, contentFingerprint, reindexCount: nextCount }
      } else {
        const ins = this.db
          .prepare(
            `INSERT INTO conversations (
               id, source, workspace_root, title, branch, transcript_path, updated_at, content_fingerprint, reindex_count, is_subagent, parent_conversation_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
          )
          .run(
            input.id,
            input.source,
            workspaceRoot,
            cleanTitle,
            cleanBranch,
            transcriptPath,
            updatedAt,
            contentFingerprint,
            isSubagentFlag,
            parentConversationId
          )
        const ftsRowId = Number(ins.lastInsertRowid)
        this.db
          .prepare("INSERT INTO conversation_fts (rowid, title, body, branch) VALUES (?, ?, ?, ?)")
          .run(ftsRowId, cleanTitle, cleanBody, cleanBranch)
        this.db.exec("COMMIT")
        return { reindexed: true, contentFingerprint, reindexCount: 1 }
      }
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch (rollbackErr) {
        recordNonFatalError("conversationSearch", rollbackErr, "db-rollback")
      }
      throw err
    }
  }

  /**
   * Batch-indexes many conversations inside a single SQLite transaction for fast cold hydration.
   */
  upsertBatch(inputs: ReadonlyArray<IndexConversationInput>): {
    readonly total: number
    readonly reindexedCount: number
  } {
    let reindexedCount = 0
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const selStmt = this.db.prepare(
        "SELECT fts_rowid, content_fingerprint, reindex_count FROM conversations WHERE id = ?"
      )
      const insConvStmt = this.db.prepare(
        `INSERT INTO conversations (
           id, source, workspace_root, title, branch, transcript_path, updated_at, content_fingerprint, reindex_count, is_subagent, parent_conversation_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      const updConvStmt = this.db.prepare(
        `UPDATE conversations
            SET source = ?,
                workspace_root = ?,
                title = ?,
                branch = ?,
                transcript_path = ?,
                updated_at = ?,
                content_fingerprint = ?,
                reindex_count = ?,
                is_subagent = ?,
                parent_conversation_id = ?
          WHERE fts_rowid = ?`
      )
      const delFtsStmt = this.db.prepare("DELETE FROM conversation_fts WHERE rowid = ?")
      const insFtsStmt = this.db.prepare(
        "INSERT INTO conversation_fts (rowid, title, body, branch) VALUES (?, ?, ?, ?)"
      )

      for (const item of inputs) {
        const cleanTitle = sanitizeTranscriptText(item.title.trim() || "Untitled conversation")
        const cleanBranch = (item.branch ?? "").trim()
        const cleanBody = sanitizeTranscriptText(item.body)
        const transcriptPath = (item.transcriptPath ?? "").trim()
        const updatedAt = item.updatedAt ?? Date.now()
        const workspaceRoot = path.resolve(item.workspaceRoot || ".")
        const parentConversationId = (item.parentConversationId ?? "").trim()
        const isSubagentFlag = isSubagentOrDelegateConversation({
          id: item.id,
          isSubagent: item.isSubagent,
          parentConversationId,
          transcriptPath
        })
          ? 1
          : 0
        const fp = computeConversationFingerprint({
          title: cleanTitle,
          branch: cleanBranch,
          body: cleanBody,
          transcriptPath,
          isSubagent: isSubagentFlag === 1,
          parentConversationId
        })
        const existing = selStmt.get(item.id) as
          | { fts_rowid: number; content_fingerprint: string; reindex_count: number }
          | undefined
        if (existing && existing.content_fingerprint === fp) {
          continue
        }
        reindexedCount += 1
        if (existing) {
          const nextCount = Number(existing.reindex_count) + 1
          updConvStmt.run(
            item.source,
            workspaceRoot,
            cleanTitle,
            cleanBranch,
            transcriptPath,
            updatedAt,
            fp,
            nextCount,
            isSubagentFlag,
            parentConversationId,
            existing.fts_rowid
          )
          delFtsStmt.run(existing.fts_rowid)
          insFtsStmt.run(existing.fts_rowid, cleanTitle, cleanBody, cleanBranch)
        } else {
          const ins = insConvStmt.run(
            item.id,
            item.source,
            workspaceRoot,
            cleanTitle,
            cleanBranch,
            transcriptPath,
            updatedAt,
            fp,
            isSubagentFlag,
            parentConversationId
          )
          insFtsStmt.run(Number(ins.lastInsertRowid), cleanTitle, cleanBody, cleanBranch)
        }
      }
      this.db.exec("COMMIT")
      return { total: inputs.length, reindexedCount }
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch (rollbackErr) {
        recordNonFatalError("conversationSearch", rollbackErr, "db-rollback")
      }
      throw err
    }
  }

  search(input: SearchConversationsInput): SearchConversationsOutput {
    const t0 = performance.now()
    const limit = Math.max(1, Math.min(25, input.limit ?? 10))
    const scope = input.scope ?? "all"
    const sourceFilter = input.source && input.source !== "all" ? input.source : null
    const includeSubagents = input.includeSubagents === true
    const workspaceFilter =
      scope === "workspace" && input.workspaceRoot ? path.resolve(input.workspaceRoot) : null
    const ftsQuery = normalizeFts5AndQuery(input.query)

    if (!ftsQuery) {
      const whereParts: Array<string> = []
      const params: Array<string | number> = []
      if (!includeSubagents) {
        whereParts.push("is_subagent = 0")
      }
      if (workspaceFilter) {
        whereParts.push("workspace_root = ?")
        params.push(workspaceFilter)
      }
      if (sourceFilter) {
        whereParts.push("source = ?")
        params.push(sourceFilter)
      }
      params.push(limit)
      const sql = `
        SELECT id, source, workspace_root, title, branch, transcript_path, updated_at, is_subagent, parent_conversation_id
          FROM conversations
         ${whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : ""}
         ORDER BY updated_at DESC
         LIMIT ?
      `
      const rows = this.db.prepare(sql).all(...params) as Array<{
        id: string
        source: ConversationIndexSource
        workspace_root: string
        title: string
        branch: string
        transcript_path: string
        updated_at: number
        is_subagent: number
        parent_conversation_id: string
      }>
      const elapsedMs = Math.round((performance.now() - t0) * 100) / 100
      return {
        query: input.query,
        normalizedFtsQuery: "",
        elapsedMs,
        count: rows.length,
        results: rows.map((r, idx) => ({
          conversationId: r.id,
          source: r.source,
          workspaceRoot: r.workspace_root,
          title: r.title,
          branch: r.branch,
          transcriptPath: r.transcript_path,
          updatedAt: Number(r.updated_at),
          snippet: r.title,
          rank: idx + 1,
          ...(r.is_subagent === 1 ? { isSubagent: true } : {}),
          ...(r.parent_conversation_id ? { parentConversationId: r.parent_conversation_id } : {})
        }))
      }
    }

    const whereParts: Array<string> = ["conversation_fts MATCH ?"]
    const params: Array<string | number> = [ftsQuery]
    if (!includeSubagents) {
      whereParts.push("c.is_subagent = 0")
    }
    if (workspaceFilter) {
      whereParts.push("c.workspace_root = ?")
      params.push(workspaceFilter)
    }
    if (sourceFilter) {
      whereParts.push("c.source = ?")
      params.push(sourceFilter)
    }
    params.push(limit)

    const sql = `
      SELECT c.id,
             c.source,
             c.workspace_root,
             c.title,
             c.branch,
             c.transcript_path,
             c.updated_at,
             c.is_subagent,
             c.parent_conversation_id,
             snippet(conversation_fts, 1, '[', ']', ' … ', 24) AS snippet_text,
             bm25(conversation_fts, 5.0, 1.0, 2.0) AS bm25_score
        FROM conversation_fts
        JOIN conversations c ON c.fts_rowid = conversation_fts.rowid
       WHERE ${whereParts.join(" AND ")}
       ORDER BY bm25_score ASC, c.updated_at DESC
       LIMIT ?
    `
    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: string
      source: ConversationIndexSource
      workspace_root: string
      title: string
      branch: string
      transcript_path: string
      updated_at: number
      is_subagent: number
      parent_conversation_id: string
      snippet_text: string
      bm25_score: number
    }>
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100

    return {
      query: input.query,
      normalizedFtsQuery: ftsQuery,
      elapsedMs,
      count: rows.length,
      results: rows.map((r) => ({
        conversationId: r.id,
        source: r.source,
        workspaceRoot: r.workspace_root,
        title: r.title,
        branch: r.branch,
        transcriptPath: r.transcript_path,
        updatedAt: Number(r.updated_at),
        snippet: r.snippet_text || r.title,
        rank: Math.round(Number(r.bm25_score) * 1000) / 1000,
        ...(r.is_subagent === 1 ? { isSubagent: true } : {}),
        ...(r.parent_conversation_id ? { parentConversationId: r.parent_conversation_id } : {})
      }))
    }
  }
}

/**
 * Convenience helper opening `ConversationSearchIndex` for a single search query (`#47191`).
 * Excludes child subagent & external delegate transcripts by default unless `includeSubagents: true`.
 */
export const searchConversations = (
  input: SearchConversationsInput & { readonly dbPath?: string | undefined }
): SearchConversationsOutput => {
  const idx = new ConversationSearchIndex(input.dbPath)
  try {
    return idx.search(input)
  } finally {
    idx.close()
  }
}
