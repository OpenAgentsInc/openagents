/**
 * Dual-projected SQLite session catalog, durable execution claims (`session_claims`),
 * and contentless `FTS5` search (`SessionCatalogService`) built on `@effect/sql` (`#sqlite`).
 *
 * Zero `drizzle-orm`, zero native C++ addons (`node:sqlite` under Node 24, `bun:sqlite` under Bun 1.4).
 *
 * Adapted in part from `anomalyco/opencode` (`packages/core/src/database/database.ts`
 * and `packages/core/src/session/search-index.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { makeGlobalNode, type GlobalTag } from "@openagentsinc/shared/effect"
import type * as LayerNode from "@openagentsinc/shared/effect/layerNode.ts"
import * as SqliteDriver from "#sqlite"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import {
  applySessionCatalogMigrations,
  restrictSqliteFilesToOwner,
  type AppliedCatalogSchemaInfo
} from "./migrations.ts"

export const SESSION_CATALOG_FILENAME = ".session-catalog.sqlite"
export const MAX_FTS_COLUMN_CHARS = 64 * 1024
export const MAX_FTS_PREVIEW_CHARS = 180
export const DEFAULT_CLAIM_STALE_MS = 30_000

export function resolveSessionCatalogDbPath(sessionsDir: string): string {
  return path.join(path.resolve(sessionsDir), SESSION_CATALOG_FILENAME)
}

// ---------------------------------------------------------------------------
// Secret Scrubbing & Diacritic Folding
// ---------------------------------------------------------------------------

const DATA_URI_MEDIA_RE =
  /data:(?:image|audio|video|application\/octet-stream|application\/pdf)[^"'\s)]*;base64,[A-Za-z0-9+/=\s]{32,}/gi
const LONG_RAW_BASE64_RE = /\b[A-Za-z0-9+/]{180,}={0,2}\b/g

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:live-|test-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g,
  /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[bpaors]-[A-Za-z0-9-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bhf_[A-Za-z0-9]{24,}\b/g,
  /\bnsec1[02-9ac-hj-np-z]{20,}\b/g,
  /\boa_(?:at|agent|rt|sk)_[A-Za-z0-9._-]{12,}\b/g,
  /\bpfct_[A-Za-z0-9._~+=-]{6,}/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
]

const ENV_ASSIGNMENT_SECRET_RE =
  /(\b(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|ACCESS_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|AUTH_TOKEN|API_TOKEN|CLIENT_SECRET|SIGNING_KEY|SIGNING_SECRET|WEBHOOK_SECRET|SESSION_TOKEN|SESSION_SECRET|PASSWORD|PASSWD))\s*[:=]\s*["']?)([^\s"'`;,\r\n]{6,})(["']?)/gi

/**
 * Scrubs credentials, API tokens, Bearer headers, JWTs, PEM private keys,
 * data-URI media, and raw high-entropy base64 blobs before indexing into `FTS5`.
 */
export function redactCatalogSecrets(raw: string): string {
  if (!raw || raw.length === 0) return ""
  let out = raw.replace(DATA_URI_MEDIA_RE, "[omitted-base64-media]")
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "[REDACTED_SECRET]")
  }
  out = out.replace(ENV_ASSIGNMENT_SECRET_RE, "$1[REDACTED_SECRET]$3")
  out = out.replace(LONG_RAW_BASE64_RE, (candidate) => {
    const hasMixed =
      /[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /[0-9+/=]/.test(candidate)
    return hasMixed ? "[omitted-base64-blob]" : candidate
  })
  return out
}

export const scrubCatalogText = redactCatalogSecrets

/**
 * Extra non-decomposable Latin letters folded identically on write and query
 * (adapted from `anomalyco/opencode` `packages/core/src/session/search-index.ts`, MIT).
 */
const EXTRA_ASCII_FOLDS: ReadonlyArray<readonly [string, string]> = [
  ["đ", "d"],
  ["Đ", "D"],
  ["ð", "d"],
  ["Ð", "D"],
  ["ł", "l"],
  ["Ł", "L"],
  ["ø", "o"],
  ["Ø", "O"],
  ["ħ", "h"],
  ["Ħ", "H"],
  ["ı", "i"],
  ["ŋ", "n"],
  ["Ŋ", "N"],
  ["ß", "ss"],
  ["æ", "ae"],
  ["Æ", "AE"],
  ["œ", "oe"],
  ["Œ", "OE"],
  ["þ", "th"],
  ["Þ", "TH"]
]

export function foldCatalogSearchText(value: string): string {
  if (!value) return ""
  let out = value
  for (const [from, to] of EXTRA_ASCII_FOLDS) {
    if (out.includes(from)) {
      out = out.replaceAll(from, to)
    }
  }
  return out
}

export function normalizeSessionTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
}

export function normalizeSessionTags(tags: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const item of tags) {
    const clean = normalizeSessionTag(item)
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

export interface ParsedCatalogQuery {
  readonly ftsQuery: string
  readonly requiredTags: ReadonlyArray<string>
}

/**
 * Parses inline `tag:<name>` / `#<tag>` filters and normalizes remaining search words
 * into a safe FTS5 boolean `AND` prefix query (`"tok"* AND ...`) that never throws
 * on punctuation, hyphens, paths, colons, or FTS5 reserved keywords.
 */
export function parseCatalogSearchQuery(rawQuery: string): ParsedCatalogQuery {
  const tagFilters: Array<string> = []
  const stripped = rawQuery.replace(/(?:^|\s)(?:tag:|#)([A-Za-z0-9._/-]+)/g, (_match, rawTag: string) => {
    const normalized = normalizeSessionTag(rawTag)
    if (normalized.length > 0) {
      tagFilters.push(normalized)
    }
    return " "
  })

  const FTS_OPERATOR_WORDS = new Set(["AND", "OR", "NOT", "NEAR"])
  const folded = foldCatalogSearchText(stripped)
  const rawTokens = folded
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length > 0)
  const nonOperatorTokens = rawTokens.filter((tok) => !FTS_OPERATOR_WORDS.has(tok))
  const tokens = (nonOperatorTokens.length > 0 ? nonOperatorTokens : rawTokens).slice(0, 12)

  const ftsQuery =
    tokens.length === 0
      ? ""
      : tokens.map((tok) => `"${tok.replaceAll('"', '""')}"*`).join(" AND ")

  return {
    ftsQuery,
    requiredTags: normalizeSessionTags(tagFilters)
  }
}

function compactPreview(raw: string): string {
  const collapsed = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
  if (collapsed.length <= MAX_FTS_PREVIEW_CHARS) return collapsed
  return `${collapsed.slice(0, MAX_FTS_PREVIEW_CHARS - 1).trimEnd()}…`
}

function prepareFtsField(raw: string | undefined): {
  readonly scrubbed: string
  readonly indexed: string
} {
  if (!raw || raw.length === 0) return { scrubbed: "", indexed: "" }
  const sliced = raw.length > MAX_FTS_COLUMN_CHARS ? raw.slice(0, MAX_FTS_COLUMN_CHARS) : raw
  const scrubbed = redactCatalogSecrets(sliced)
  const indexed = foldCatalogSearchText(scrubbed)
  return { scrubbed, indexed }
}

// ---------------------------------------------------------------------------
// Schemas & Domain Errors
// ---------------------------------------------------------------------------

export class SessionCatalogError extends Schema.TaggedError<
  SessionCatalogError,
  { readonly brand: unique symbol }
>()("SessionCatalogError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect())
}) {
  override get message(): string {
    return `${this.operation}: ${this.detail}`
  }
}

export const SessionClaimStatus = Schema.Literals(["active", "draining", "released"])
export type SessionClaimStatus = typeof SessionClaimStatus.Type

export const SessionClaimRecord = Schema.Struct({
  sessionId: Schema.String,
  holderId: Schema.String,
  pid: Schema.Number,
  claimedAtMs: Schema.Number,
  heartbeatAtMs: Schema.Number,
  status: SessionClaimStatus
})
export interface SessionClaimRecord extends Schema.Schema.Type<typeof SessionClaimRecord> {}

export const CatalogEntryKind = Schema.Literals(["meta", "user", "assistant", "compaction"])
export type CatalogEntryKind = typeof CatalogEntryKind.Type

export const CatalogSessionRecord = Schema.Struct({
  sessionId: Schema.String,
  filePath: Schema.String,
  fileName: Schema.String,
  cwd: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  startedAt: Schema.String,
  updatedAt: Schema.String,
  sortTsMs: Schema.Number,
  turns: Schema.Number,
  firstPrompt: Schema.String,
  sessionName: Schema.optionalKey(Schema.String),
  tags: Schema.Array(Schema.String),
  totalTokens: Schema.Number,
  parentSessionId: Schema.optionalKey(Schema.String),
  isSubagent: Schema.Boolean,
  fileMtimeMs: Schema.Number,
  fileSizeBytes: Schema.Number,
  ftsIndexed: Schema.Boolean
})
export interface CatalogSessionRecord extends Schema.Schema.Type<typeof CatalogSessionRecord> {}

export interface CatalogFtsTurnEntry {
  readonly turnNumber: number
  readonly entryKind: Exclude<CatalogEntryKind, "meta">
  readonly subKey?: string | undefined
  readonly userText?: string | undefined
  readonly assistantText?: string | undefined
  readonly summaryText?: string | undefined
}

export interface UpsertCatalogSessionInput {
  readonly sessionId: string
  readonly filePath: string
  readonly cwd: string
  readonly provider: string
  readonly model: string
  readonly startedAt: string
  readonly updatedAt: string
  readonly sortTsMs?: number | undefined
  readonly turns: number
  readonly firstPrompt: string
  readonly sessionName?: string | null | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly totalTokens: number
  readonly parentSessionId?: string | null | undefined
  readonly isSubagent?: boolean | undefined
  readonly fileMtimeMs?: number | undefined
  readonly fileSizeBytes?: number | undefined
  readonly ftsIndexed?: boolean | undefined
  readonly replaceTurnEntries?: boolean | undefined
  readonly turnEntries?: ReadonlyArray<CatalogFtsTurnEntry> | undefined
}

export interface AppendCatalogTurnInput {
  readonly sessionId: string
  readonly filePath: string
  readonly cwd?: string | undefined
  readonly provider?: string | undefined
  readonly model?: string | undefined
  readonly startedAt?: string | undefined
  readonly updatedAt: string
  readonly sortTsMs?: number | undefined
  readonly turnsDelta?: number | undefined
  readonly maxTurnNumber?: number | undefined
  readonly firstPromptCandidate?: string | undefined
  readonly totalTokens?: number | undefined
  readonly tokensDelta?: number | undefined
  readonly fileMtimeMs?: number | undefined
  readonly fileSizeBytes?: number | undefined
  readonly entries: ReadonlyArray<CatalogFtsTurnEntry>
}

export interface ListCatalogSessionsOptions {
  readonly cwd?: string | undefined
  readonly limit?: number | undefined
  readonly includeEmpty?: boolean | undefined
  readonly includeSubagents?: boolean | undefined
  readonly tag?: string | undefined
  readonly parentSessionId?: string | undefined
}

export interface SearchCatalogSessionsOptions {
  readonly query: string
  readonly cwd?: string | undefined
  readonly limit?: number | undefined
  readonly includeSubagents?: boolean | undefined
  readonly tag?: string | undefined
}

export interface CatalogSearchHit {
  readonly session: CatalogSessionRecord
  readonly rank: number
  readonly matchedTurn: number
  readonly matchedKind: CatalogEntryKind
  readonly preview: string
}

export interface CatalogSearchResult {
  readonly query: string
  readonly normalizedFtsQuery: string
  readonly elapsedMs: number
  readonly hits: ReadonlyArray<CatalogSearchHit>
}

export interface AcquireSessionClaimInput {
  readonly sessionId: string
  readonly holderId: string
  readonly pid?: number | undefined
  readonly nowMs?: number | undefined
  readonly staleAfterMs?: number | undefined
}

export type AcquireSessionClaimOutcome =
  | {
      readonly acquired: true
      readonly claim: SessionClaimRecord
      readonly tookOverStale: boolean
    }
  | {
      readonly acquired: false
      readonly existing: SessionClaimRecord
    }

export interface CatalogFileState {
  readonly sessionId: string
  readonly filePath: string
  readonly cwd: string
  readonly fileMtimeMs: number
  readonly fileSizeBytes: number
  readonly ftsIndexed: boolean
}

// ---------------------------------------------------------------------------
// Internal SQL Row Decoders
// ---------------------------------------------------------------------------

const TagsArrayFromJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String))
const decodeTagsJson = Schema.decodeUnknownOption(TagsArrayFromJsonSchema)

const SqlNumericSchema = Schema.Union([Schema.Number, Schema.BigInt])

function toJsNumber(value: number | bigint): number {
  return typeof value === "bigint" ? Number(value) : value
}

const RawSessionDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  file_path: Schema.String,
  file_name: Schema.String,
  cwd: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  started_at: Schema.String,
  updated_at: Schema.String,
  sort_ts_ms: SqlNumericSchema,
  turns: SqlNumericSchema,
  first_prompt: Schema.String,
  session_name: Schema.NullOr(Schema.String),
  tags_json: Schema.String,
  total_tokens: SqlNumericSchema,
  parent_session_id: Schema.NullOr(Schema.String),
  is_subagent: SqlNumericSchema,
  file_mtime_ms: SqlNumericSchema,
  file_size_bytes: SqlNumericSchema,
  fts_indexed: SqlNumericSchema
})

const RawSearchHitDbRowSchema = RawSessionDbRowSchema.pipe(
  Schema.fieldsAssign({
    best_rank: SqlNumericSchema,
    matched_turn: SqlNumericSchema,
    matched_kind: Schema.String,
    matched_preview: Schema.String
  })
)

const RawFileStateRowSchema = Schema.Struct({
  session_id: Schema.String,
  file_path: Schema.String,
  cwd: Schema.String,
  file_mtime_ms: SqlNumericSchema,
  file_size_bytes: SqlNumericSchema,
  fts_indexed: SqlNumericSchema
})

const RawRowIdSchema = Schema.Struct({
  rowid: SqlNumericSchema
})

const RawClaimDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  holder_id: Schema.String,
  pid: SqlNumericSchema,
  claimed_at_ms: SqlNumericSchema,
  heartbeat_at_ms: SqlNumericSchema,
  status: SessionClaimStatus
})

const decodeSessionDbRow = Schema.decodeUnknownOption(RawSessionDbRowSchema)
const decodeSearchHitDbRow = Schema.decodeUnknownOption(RawSearchHitDbRowSchema)
const decodeFileStateRow = Schema.decodeUnknownOption(RawFileStateRowSchema)
const decodeRowId = Schema.decodeUnknownOption(RawRowIdSchema)
const decodeClaimDbRow = Schema.decodeUnknownOption(RawClaimDbRowSchema)

function toCatalogSessionRecord(
  row: Schema.Schema.Type<typeof RawSessionDbRowSchema>
): CatalogSessionRecord {
  const tagsOpt = decodeTagsJson(row.tags_json)
  const tags = Option.isSome(tagsOpt) ? [...tagsOpt.value] : []
  const cleanName = row.session_name?.trim()
  const cleanParent = row.parent_session_id?.trim()
  return {
    sessionId: row.session_id,
    filePath: row.file_path,
    fileName: row.file_name,
    cwd: row.cwd,
    provider: row.provider,
    model: row.model,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    sortTsMs: toJsNumber(row.sort_ts_ms),
    turns: toJsNumber(row.turns),
    firstPrompt: row.first_prompt,
    ...(cleanName && cleanName.length > 0 ? { sessionName: cleanName } : {}),
    tags,
    totalTokens: toJsNumber(row.total_tokens),
    ...(cleanParent && cleanParent.length > 0 ? { parentSessionId: cleanParent } : {}),
    isSubagent: toJsNumber(row.is_subagent) !== 0,
    fileMtimeMs: toJsNumber(row.file_mtime_ms),
    fileSizeBytes: toJsNumber(row.file_size_bytes),
    ftsIndexed: toJsNumber(row.fts_indexed) !== 0
  }
}

function toSessionClaimRecord(
  row: Schema.Schema.Type<typeof RawClaimDbRowSchema>
): SessionClaimRecord {
  return {
    sessionId: row.session_id,
    holderId: row.holder_id,
    pid: toJsNumber(row.pid),
    claimedAtMs: toJsNumber(row.claimed_at_ms),
    heartbeatAtMs: toJsNumber(row.heartbeat_at_ms),
    status: row.status
  }
}

function toCatalogEntryKind(raw: string): CatalogEntryKind {
  if (raw === "meta" || raw === "user" || raw === "assistant" || raw === "compaction") {
    return raw
  }
  return "user"
}

function wrapCatalogError(operation: string) {
  return (cause: unknown): SessionCatalogError =>
    cause instanceof SessionCatalogError
      ? cause
      : new SessionCatalogError({
          operation,
          detail: cause instanceof Error ? cause.message : String(cause),
          cause
        })
}

// ---------------------------------------------------------------------------
// Service Interface & Tag
// ---------------------------------------------------------------------------

export interface SessionCatalogServiceShape {
  readonly driver: "bun" | "node"
  readonly dbPath: string
  readonly schemaInfo: AppliedCatalogSchemaInfo

  readonly upsertSession: (
    input: UpsertCatalogSessionInput
  ) => Effect.Effect<CatalogSessionRecord, SessionCatalogError>

  readonly upsertBatch: (
    inputs: ReadonlyArray<UpsertCatalogSessionInput>
  ) => Effect.Effect<number, SessionCatalogError>

  readonly appendTurnEntries: (
    input: AppendCatalogTurnInput
  ) => Effect.Effect<void, SessionCatalogError>

  readonly renameSession: (input: {
    readonly sessionId: string
    readonly sessionName: string | null | undefined
    readonly updatedAt?: string | undefined
    readonly sortTsMs?: number | undefined
    readonly fileMtimeMs?: number | undefined
    readonly fileSizeBytes?: number | undefined
  }) => Effect.Effect<boolean, SessionCatalogError>

  readonly setSessionTags: (input: {
    readonly sessionId: string
    readonly tags: ReadonlyArray<string>
    readonly updatedAt?: string | undefined
    readonly sortTsMs?: number | undefined
    readonly fileMtimeMs?: number | undefined
    readonly fileSizeBytes?: number | undefined
  }) => Effect.Effect<ReadonlyArray<string>, SessionCatalogError>

  readonly recordFork: (input: {
    readonly sessionId: string
    readonly parentSessionId: string
    readonly session?: UpsertCatalogSessionInput | undefined
  }) => Effect.Effect<void, SessionCatalogError>

  readonly rewindSession: (input: {
    readonly sessionId: string
    readonly targetTurn: number
    readonly mode: "both" | "code-only" | "conversation-only"
    readonly updatedAt?: string | undefined
    readonly sortTsMs?: number | undefined
    readonly fileMtimeMs?: number | undefined
    readonly fileSizeBytes?: number | undefined
  }) => Effect.Effect<void, SessionCatalogError>

  readonly removeSession: (sessionId: string) => Effect.Effect<boolean, SessionCatalogError>

  readonly removeSessionsByPaths: (
    filePaths: ReadonlyArray<string>
  ) => Effect.Effect<number, SessionCatalogError>

  readonly getSession: (
    sessionId: string
  ) => Effect.Effect<Option.Option<CatalogSessionRecord>, SessionCatalogError>

  readonly listSessions: (
    options?: ListCatalogSessionsOptions
  ) => Effect.Effect<ReadonlyArray<CatalogSessionRecord>, SessionCatalogError>

  readonly getFileStates: () => Effect.Effect<
    ReadonlyMap<string, CatalogFileState>,
    SessionCatalogError
  >

  readonly searchSessions: (
    options: SearchCatalogSessionsOptions
  ) => Effect.Effect<CatalogSearchResult, SessionCatalogError>

  readonly acquireClaim: (
    input: AcquireSessionClaimInput
  ) => Effect.Effect<AcquireSessionClaimOutcome, SessionCatalogError>

  readonly heartbeatClaim: (input: {
    readonly sessionId: string
    readonly holderId: string
    readonly nowMs?: number | undefined
    readonly status?: "active" | "draining" | undefined
  }) => Effect.Effect<boolean, SessionCatalogError>

  readonly releaseClaim: (input: {
    readonly sessionId: string
    readonly holderId: string
  }) => Effect.Effect<boolean, SessionCatalogError>

  readonly getClaim: (
    sessionId: string
  ) => Effect.Effect<Option.Option<SessionClaimRecord>, SessionCatalogError>

  readonly listActiveClaims: (options?: {
    readonly nowMs?: number | undefined
    readonly staleAfterMs?: number | undefined
  }) => Effect.Effect<ReadonlyArray<SessionClaimRecord>, SessionCatalogError>

  readonly reapStaleClaims: (options?: {
    readonly nowMs?: number | undefined
    readonly staleAfterMs?: number | undefined
  }) => Effect.Effect<number, SessionCatalogError>
}

export class SessionCatalogService extends Context.Service<
  SessionCatalogService,
  SessionCatalogServiceShape
>()("@openagentsinc/agent/psionic-engine/SessionCatalogService") {}

// ---------------------------------------------------------------------------
// Internal SQL Helpers
// ---------------------------------------------------------------------------

interface FtsRowPayload {
  readonly sessionId: string
  readonly sourceKey: string
  readonly turnNumber: number
  readonly entryKind: CatalogEntryKind
  readonly title?: string | undefined
  readonly tags?: string | undefined
  readonly userText?: string | undefined
  readonly assistantText?: string | undefined
  readonly summaryText?: string | undefined
}

const upsertFtsEntryRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  payload: FtsRowPayload
) {
  const fTitle = prepareFtsField(payload.title)
  const fTags = prepareFtsField(payload.tags)
  const fUser = prepareFtsField(payload.userText)
  const fAssistant = prepareFtsField(payload.assistantText)
  const fSummary = prepareFtsField(payload.summaryText)

  const hasContent =
    fTitle.indexed.length > 0 ||
    fTags.indexed.length > 0 ||
    fUser.indexed.length > 0 ||
    fAssistant.indexed.length > 0 ||
    fSummary.indexed.length > 0

  const existingRows = yield* sql`
    SELECT rowid FROM session_fts_entries WHERE source_key = ${payload.sourceKey}
  `
  const existingOpt = existingRows.length > 0 ? decodeRowId(existingRows[0]) : Option.none()

  if (!hasContent) {
    if (Option.isSome(existingOpt)) {
      const rid = toJsNumber(existingOpt.value.rowid)
      yield* sql`DELETE FROM session_messages_fts WHERE rowid = ${rid}`
      yield* sql`DELETE FROM session_fts_entries WHERE rowid = ${rid}`
    }
    return
  }

  const rawPreviewSource =
    fUser.scrubbed ||
    fAssistant.scrubbed ||
    fSummary.scrubbed ||
    fTitle.scrubbed ||
    fTags.scrubbed
  const preview = compactPreview(rawPreviewSource)

  if (Option.isSome(existingOpt)) {
    const rid = toJsNumber(existingOpt.value.rowid)
    yield* sql`DELETE FROM session_messages_fts WHERE rowid = ${rid}`
    yield* sql`
      UPDATE session_fts_entries
         SET turn_number = ${payload.turnNumber},
             entry_kind = ${payload.entryKind},
             preview = ${preview}
       WHERE rowid = ${rid}
    `
    yield* sql`
      INSERT INTO session_messages_fts (rowid, title, tags, user_text, assistant_text, summary_text)
      VALUES (${rid}, ${fTitle.indexed}, ${fTags.indexed}, ${fUser.indexed}, ${fAssistant.indexed}, ${fSummary.indexed})
    `
    return
  }

  const insertedRows = yield* sql`
    INSERT INTO session_fts_entries (session_id, source_key, turn_number, entry_kind, preview)
    VALUES (${payload.sessionId}, ${payload.sourceKey}, ${payload.turnNumber}, ${payload.entryKind}, ${preview})
    RETURNING rowid
  `
  const insertedOpt = insertedRows.length > 0 ? decodeRowId(insertedRows[0]) : Option.none()
  if (Option.isSome(insertedOpt)) {
    const rid = toJsNumber(insertedOpt.value.rowid)
    yield* sql`
      INSERT INTO session_messages_fts (rowid, title, tags, user_text, assistant_text, summary_text)
      VALUES (${rid}, ${fTitle.indexed}, ${fTags.indexed}, ${fUser.indexed}, ${fAssistant.indexed}, ${fSummary.indexed})
    `
  }
})

const refreshSessionMetaFts = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly sessionName: string | null | undefined
    readonly firstPrompt: string
    readonly tags: ReadonlyArray<string>
  }
) {
  const titleCombined = [input.sessionName?.trim() ?? "", input.firstPrompt.trim()]
    .filter((part) => part.length > 0)
    .join(" — ")
  const tagsText = input.tags.join(" ")
  yield* upsertFtsEntryRow(sql, {
    sessionId: input.sessionId,
    sourceKey: `${input.sessionId}:meta`,
    turnNumber: 0,
    entryKind: "meta",
    title: titleCombined,
    tags: tagsText
  })
})

function buildTurnSourceKey(sessionId: string, entry: CatalogFtsTurnEntry, index: number): string {
  const suffix = entry.subKey ?? String(index)
  return `${sessionId}:t${entry.turnNumber}:${entry.entryKind}:${suffix}`
}

const upsertSingleSessionTx = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  input: UpsertCatalogSessionInput
) {
  const filePath = path.resolve(input.filePath)
  const fileName = path.basename(filePath)
  const cleanNameRaw = input.sessionName?.trim()
  const cleanName = cleanNameRaw && cleanNameRaw.length > 0 ? cleanNameRaw : null
  const cleanFirstPrompt = redactCatalogSecrets(input.firstPrompt.trim())
  const normalizedTags = input.tags ? normalizeSessionTags(input.tags) : undefined
  const parentSessionIdRaw = input.parentSessionId?.trim()
  const parentSessionId =
    parentSessionIdRaw && parentSessionIdRaw.length > 0 ? parentSessionIdRaw : null
  const isSubagent = input.isSubagent === true ? 1 : 0
  const fileMtimeMs = input.fileMtimeMs ?? 0
  const fileSizeBytes = input.fileSizeBytes ?? 0
  const sortTsMs =
    input.sortTsMs ??
    (fileMtimeMs > 0 ? fileMtimeMs : Date.parse(input.updatedAt) || Date.now())
  const ftsIndexed =
    input.ftsIndexed === true || (input.turnEntries !== undefined && input.turnEntries.length > 0)
      ? 1
      : 0

  const existingRows = yield* sql`
    SELECT * FROM sessions WHERE session_id = ${input.sessionId}
  `
  const existingOpt = existingRows.length > 0 ? decodeSessionDbRow(existingRows[0]) : Option.none()
  const existingRecord = Option.isSome(existingOpt)
    ? toCatalogSessionRecord(existingOpt.value)
    : undefined

  // Remove any stale row claiming the same `file_path` under a different `session_id`
  yield* sql`
    DELETE FROM sessions WHERE file_path = ${filePath} AND session_id != ${input.sessionId}
  `

  const effectiveTags = normalizedTags ?? existingRecord?.tags ?? []
  const tagsJson = JSON.stringify(effectiveTags)
  const effectiveParent =
    input.parentSessionId !== undefined
      ? parentSessionId
      : (existingRecord?.parentSessionId ?? null)
  const effectiveFtsIndexed =
    ftsIndexed === 1 || existingRecord?.ftsIndexed === true ? 1 : 0

  yield* sql`
    INSERT INTO sessions (
      session_id,
      file_path,
      file_name,
      cwd,
      provider,
      model,
      started_at,
      updated_at,
      sort_ts_ms,
      turns,
      first_prompt,
      session_name,
      tags_json,
      total_tokens,
      parent_session_id,
      is_subagent,
      file_mtime_ms,
      file_size_bytes,
      fts_indexed
    ) VALUES (
      ${input.sessionId},
      ${filePath},
      ${fileName},
      ${input.cwd},
      ${input.provider},
      ${input.model},
      ${input.startedAt},
      ${input.updatedAt},
      ${sortTsMs},
      ${input.turns},
      ${cleanFirstPrompt},
      ${cleanName},
      ${tagsJson},
      ${input.totalTokens},
      ${effectiveParent},
      ${isSubagent},
      ${fileMtimeMs},
      ${fileSizeBytes},
      ${effectiveFtsIndexed}
    )
    ON CONFLICT(session_id) DO UPDATE SET
      file_path = excluded.file_path,
      file_name = excluded.file_name,
      cwd = excluded.cwd,
      provider = excluded.provider,
      model = excluded.model,
      started_at = excluded.started_at,
      updated_at = excluded.updated_at,
      sort_ts_ms = excluded.sort_ts_ms,
      turns = excluded.turns,
      first_prompt = excluded.first_prompt,
      session_name = excluded.session_name,
      tags_json = excluded.tags_json,
      total_tokens = excluded.total_tokens,
      parent_session_id = excluded.parent_session_id,
      is_subagent = excluded.is_subagent,
      file_mtime_ms = excluded.file_mtime_ms,
      file_size_bytes = excluded.file_size_bytes,
      fts_indexed = excluded.fts_indexed
  `

  yield* refreshSessionMetaFts(sql, {
    sessionId: input.sessionId,
    sessionName: cleanName,
    firstPrompt: cleanFirstPrompt,
    tags: effectiveTags
  })

  if (input.replaceTurnEntries === true) {
    yield* sql`
      DELETE FROM session_messages_fts
       WHERE rowid IN (
         SELECT rowid FROM session_fts_entries
          WHERE session_id = ${input.sessionId} AND entry_kind != 'meta'
       )
    `
    yield* sql`
      DELETE FROM session_fts_entries
       WHERE session_id = ${input.sessionId} AND entry_kind != 'meta'
    `
  }

  if (input.turnEntries && input.turnEntries.length > 0) {
    for (let i = 0; i < input.turnEntries.length; i += 1) {
      const entry = input.turnEntries[i]!
      yield* upsertFtsEntryRow(sql, {
        sessionId: input.sessionId,
        sourceKey: buildTurnSourceKey(input.sessionId, entry, i),
        turnNumber: entry.turnNumber,
        entryKind: entry.entryKind,
        userText: entry.userText,
        assistantText: entry.assistantText,
        summaryText: entry.summaryText
      })
    }
  }

  return {
    sessionId: input.sessionId,
    filePath,
    fileName,
    cwd: input.cwd,
    provider: input.provider,
    model: input.model,
    startedAt: input.startedAt,
    updatedAt: input.updatedAt,
    sortTsMs,
    turns: input.turns,
    firstPrompt: cleanFirstPrompt,
    ...(cleanName !== null ? { sessionName: cleanName } : {}),
    tags: effectiveTags,
    totalTokens: input.totalTokens,
    ...(effectiveParent !== null ? { parentSessionId: effectiveParent } : {}),
    isSubagent: isSubagent !== 0,
    fileMtimeMs,
    fileSizeBytes,
    ftsIndexed: effectiveFtsIndexed !== 0
  } satisfies CatalogSessionRecord
})

// ---------------------------------------------------------------------------
// Service Implementation & Layers
// ---------------------------------------------------------------------------

const makeSessionCatalogService = Effect.fn("SessionCatalogService.make")(function* (
  dbPath: string
) {
  const sql = yield* SqlClient.SqlClient
  const schemaInfo = yield* applySessionCatalogMigrations(sql, dbPath).pipe(Effect.orDie)
  let sidecarsTightened = dbPath === ":memory:"

  const maybeTightenSidecars = (): void => {
    if (sidecarsTightened || dbPath === ":memory:") return
    if (fs.existsSync(`${dbPath}-wal`)) {
      restrictSqliteFilesToOwner(dbPath)
      sidecarsTightened = true
    }
  }

  const upsertSession = Effect.fn("SessionCatalog.upsertSession")(
    function* (input: UpsertCatalogSessionInput) {
      const record = yield* sql.withTransaction(upsertSingleSessionTx(sql, input))
      maybeTightenSidecars()
      return record
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.upsertSession"))
  )

  const upsertBatch = Effect.fn("SessionCatalog.upsertBatch")(
    function* (inputs: ReadonlyArray<UpsertCatalogSessionInput>) {
      if (inputs.length === 0) return 0
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (const item of inputs) {
            yield* upsertSingleSessionTx(sql, item)
          }
        })
      )
      maybeTightenSidecars()
      return inputs.length
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.upsertBatch"))
  )

  const appendTurnEntries = Effect.fn("SessionCatalog.appendTurnEntries")(
    function* (input: AppendCatalogTurnInput) {
      const filePath = path.resolve(input.filePath)
      const fileName = path.basename(filePath)
      const sortTsMs =
        input.sortTsMs ??
        (input.fileMtimeMs !== undefined && input.fileMtimeMs > 0
          ? input.fileMtimeMs
          : Date.parse(input.updatedAt) || Date.now())

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const existingRows = yield* sql`
            SELECT * FROM sessions WHERE session_id = ${input.sessionId}
          `
          const existingOpt =
            existingRows.length > 0 ? decodeSessionDbRow(existingRows[0]) : Option.none()

          const cleanPromptCandidate = input.firstPromptCandidate
            ? redactCatalogSecrets(input.firstPromptCandidate.trim())
            : ""

          if (Option.isNone(existingOpt)) {
            const initialTurns = Math.max(
              input.maxTurnNumber ?? 0,
              input.turnsDelta ?? 0
            )
            const initialTokens = Math.max(
              0,
              input.totalTokens ?? input.tokensDelta ?? 0
            )
            yield* sql`
              INSERT INTO sessions (
                session_id,
                file_path,
                file_name,
                cwd,
                provider,
                model,
                started_at,
                updated_at,
                sort_ts_ms,
                turns,
                first_prompt,
                session_name,
                tags_json,
                total_tokens,
                parent_session_id,
                is_subagent,
                file_mtime_ms,
                file_size_bytes,
                fts_indexed
              ) VALUES (
                ${input.sessionId},
                ${filePath},
                ${fileName},
                ${input.cwd ?? ""},
                ${input.provider ?? "unknown"},
                ${input.model ?? "unknown"},
                ${input.startedAt ?? input.updatedAt},
                ${input.updatedAt},
                ${sortTsMs},
                ${initialTurns},
                ${cleanPromptCandidate},
                ${null},
                ${"[]"},
                ${initialTokens},
                ${null},
                ${0},
                ${input.fileMtimeMs ?? 0},
                ${input.fileSizeBytes ?? 0},
                ${1}
              )
            `
            if (cleanPromptCandidate.length > 0) {
              yield* refreshSessionMetaFts(sql, {
                sessionId: input.sessionId,
                sessionName: null,
                firstPrompt: cleanPromptCandidate,
                tags: []
              })
            }
          } else {
            const current = toCatalogSessionRecord(existingOpt.value)
            const nextTurns = Math.max(
              current.turns + (input.turnsDelta ?? 0),
              input.maxTurnNumber ?? current.turns
            )
            const nextFirstPrompt =
              current.firstPrompt.length > 0 ? current.firstPrompt : cleanPromptCandidate
            const nextTokens =
              input.totalTokens !== undefined
                ? input.totalTokens
                : current.totalTokens + (input.tokensDelta ?? 0)
            const nextMtime = input.fileMtimeMs ?? current.fileMtimeMs
            const nextSize = input.fileSizeBytes ?? current.fileSizeBytes

            yield* sql`
              UPDATE sessions
                 SET updated_at = ${input.updatedAt},
                     sort_ts_ms = ${sortTsMs},
                     turns = ${nextTurns},
                     first_prompt = ${nextFirstPrompt},
                     total_tokens = ${nextTokens},
                     file_mtime_ms = ${nextMtime},
                     file_size_bytes = ${nextSize},
                     fts_indexed = 1
               WHERE session_id = ${input.sessionId}
            `

            if (current.firstPrompt.length === 0 && nextFirstPrompt.length > 0) {
              yield* refreshSessionMetaFts(sql, {
                sessionId: input.sessionId,
                sessionName: current.sessionName,
                firstPrompt: nextFirstPrompt,
                tags: current.tags
              })
            }
          }

          for (let i = 0; i < input.entries.length; i += 1) {
            const entry = input.entries[i]!
            yield* upsertFtsEntryRow(sql, {
              sessionId: input.sessionId,
              sourceKey: buildTurnSourceKey(input.sessionId, entry, i),
              turnNumber: entry.turnNumber,
              entryKind: entry.entryKind,
              userText: entry.userText,
              assistantText: entry.assistantText,
              summaryText: entry.summaryText
            })
          }
        })
      )
      maybeTightenSidecars()
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.appendTurnEntries"))
  )

  const renameSession = Effect.fn("SessionCatalog.renameSession")(
    function* (input: {
      readonly sessionId: string
      readonly sessionName: string | null | undefined
      readonly updatedAt?: string | undefined
      readonly sortTsMs?: number | undefined
      readonly fileMtimeMs?: number | undefined
      readonly fileSizeBytes?: number | undefined
    }) {
      const cleanedRaw = input.sessionName?.trim()
      const cleaned =
        cleanedRaw && cleanedRaw.length > 0 ? redactCatalogSecrets(cleanedRaw.slice(0, 120)) : null
      const nowIso = input.updatedAt ?? new Date().toISOString()

      const updated = yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`SELECT * FROM sessions WHERE session_id = ${input.sessionId}`
          const existingOpt = rows.length > 0 ? decodeSessionDbRow(rows[0]) : Option.none()
          if (Option.isNone(existingOpt)) return false
          const current = toCatalogSessionRecord(existingOpt.value)
          const nextSortTs = input.sortTsMs ?? input.fileMtimeMs ?? Date.now()
          const nextMtime = input.fileMtimeMs ?? current.fileMtimeMs
          const nextSize = input.fileSizeBytes ?? current.fileSizeBytes

          yield* sql`
            UPDATE sessions
               SET session_name = ${cleaned},
                   updated_at = ${nowIso},
                   sort_ts_ms = ${nextSortTs},
                   file_mtime_ms = ${nextMtime},
                   file_size_bytes = ${nextSize}
             WHERE session_id = ${input.sessionId}
          `
          yield* refreshSessionMetaFts(sql, {
            sessionId: input.sessionId,
            sessionName: cleaned,
            firstPrompt: current.firstPrompt,
            tags: current.tags
          })
          return true
        })
      )
      maybeTightenSidecars()
      return updated
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.renameSession"))
  )

  const setSessionTags = Effect.fn("SessionCatalog.setSessionTags")(
    function* (input: {
      readonly sessionId: string
      readonly tags: ReadonlyArray<string>
      readonly updatedAt?: string | undefined
      readonly sortTsMs?: number | undefined
      readonly fileMtimeMs?: number | undefined
      readonly fileSizeBytes?: number | undefined
    }) {
      const normalized = normalizeSessionTags(input.tags)
      const tagsJson = JSON.stringify(normalized)
      const nowIso = input.updatedAt ?? new Date().toISOString()

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`SELECT * FROM sessions WHERE session_id = ${input.sessionId}`
          const existingOpt = rows.length > 0 ? decodeSessionDbRow(rows[0]) : Option.none()
          if (Option.isNone(existingOpt)) return
          const current = toCatalogSessionRecord(existingOpt.value)
          const nextSortTs = input.sortTsMs ?? input.fileMtimeMs ?? Date.now()
          const nextMtime = input.fileMtimeMs ?? current.fileMtimeMs
          const nextSize = input.fileSizeBytes ?? current.fileSizeBytes

          yield* sql`
            UPDATE sessions
               SET tags_json = ${tagsJson},
                   updated_at = ${nowIso},
                   sort_ts_ms = ${nextSortTs},
                   file_mtime_ms = ${nextMtime},
                   file_size_bytes = ${nextSize}
             WHERE session_id = ${input.sessionId}
          `
          yield* refreshSessionMetaFts(sql, {
            sessionId: input.sessionId,
            sessionName: current.sessionName,
            firstPrompt: current.firstPrompt,
            tags: normalized
          })
        })
      )
      maybeTightenSidecars()
      return normalized
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.setSessionTags"))
  )

  const recordFork = Effect.fn("SessionCatalog.recordFork")(
    function* (input: {
      readonly sessionId: string
      readonly parentSessionId: string
      readonly session?: UpsertCatalogSessionInput | undefined
    }) {
      const cleanParent = input.parentSessionId.trim()
      yield* sql.withTransaction(
        Effect.gen(function* () {
          if (input.session) {
            yield* upsertSingleSessionTx(sql, {
              ...input.session,
              sessionId: input.sessionId,
              parentSessionId: cleanParent
            })
          } else {
            yield* sql`
              UPDATE sessions
                 SET parent_session_id = ${cleanParent}
               WHERE session_id = ${input.sessionId}
            `
          }
        })
      )
      maybeTightenSidecars()
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.recordFork"))
  )

  const rewindSession = Effect.fn("SessionCatalog.rewindSession")(
    function* (input: {
      readonly sessionId: string
      readonly targetTurn: number
      readonly mode: "both" | "code-only" | "conversation-only"
      readonly updatedAt?: string | undefined
      readonly sortTsMs?: number | undefined
      readonly fileMtimeMs?: number | undefined
      readonly fileSizeBytes?: number | undefined
    }) {
      const nowIso = input.updatedAt ?? new Date().toISOString()
      const clampedTarget = Math.max(0, Math.floor(input.targetTurn))

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`SELECT * FROM sessions WHERE session_id = ${input.sessionId}`
          const existingOpt = rows.length > 0 ? decodeSessionDbRow(rows[0]) : Option.none()
          if (Option.isNone(existingOpt)) return
          const current = toCatalogSessionRecord(existingOpt.value)
          const nextSortTs = input.sortTsMs ?? input.fileMtimeMs ?? Date.now()
          const nextMtime = input.fileMtimeMs ?? current.fileMtimeMs
          const nextSize = input.fileSizeBytes ?? current.fileSizeBytes

          if (input.mode === "code-only") {
            yield* sql`
              UPDATE sessions
                 SET updated_at = ${nowIso},
                     sort_ts_ms = ${nextSortTs},
                     file_mtime_ms = ${nextMtime},
                     file_size_bytes = ${nextSize}
               WHERE session_id = ${input.sessionId}
            `
            return
          }

          yield* sql`
            DELETE FROM session_messages_fts
             WHERE rowid IN (
               SELECT rowid FROM session_fts_entries
                WHERE session_id = ${input.sessionId}
                  AND entry_kind != 'meta'
                  AND turn_number > ${clampedTarget}
             )
          `
          yield* sql`
            DELETE FROM session_fts_entries
             WHERE session_id = ${input.sessionId}
               AND entry_kind != 'meta'
               AND turn_number > ${clampedTarget}
          `

          const nextTurns = Math.min(current.turns, clampedTarget)
          const nextFirstPrompt = clampedTarget <= 0 ? "" : current.firstPrompt

          yield* sql`
            UPDATE sessions
               SET turns = ${nextTurns},
                   first_prompt = ${nextFirstPrompt},
                   updated_at = ${nowIso},
                   sort_ts_ms = ${nextSortTs},
                   file_mtime_ms = ${nextMtime},
                   file_size_bytes = ${nextSize}
             WHERE session_id = ${input.sessionId}
          `

          if (nextFirstPrompt !== current.firstPrompt) {
            yield* refreshSessionMetaFts(sql, {
              sessionId: input.sessionId,
              sessionName: current.sessionName,
              firstPrompt: nextFirstPrompt,
              tags: current.tags
            })
          }
        })
      )
      maybeTightenSidecars()
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.rewindSession"))
  )

  const removeSession = Effect.fn("SessionCatalog.removeSession")(
    function* (sessionId: string) {
      const rows = yield* sql.withTransaction(
        sql`DELETE FROM sessions WHERE session_id = ${sessionId} RETURNING session_id`
      )
      maybeTightenSidecars()
      return rows.length > 0
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.removeSession"))
  )

  const removeSessionsByPaths = Effect.fn("SessionCatalog.removeSessionsByPaths")(
    function* (filePaths: ReadonlyArray<string>) {
      if (filePaths.length === 0) return 0
      const resolved = filePaths.map((p) => path.resolve(p))
      const deleted = yield* sql.withTransaction(
        Effect.gen(function* () {
          let total = 0
          for (let i = 0; i < resolved.length; i += 100) {
            const chunk = resolved.slice(i, i + 100)
            const rows = yield* sql`
              DELETE FROM sessions WHERE ${sql.in("file_path", chunk)} RETURNING session_id
            `
            total += rows.length
          }
          return total
        })
      )
      maybeTightenSidecars()
      return deleted
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.removeSessionsByPaths"))
  )

  const getSession = Effect.fn("SessionCatalog.getSession")(
    function* (sessionId: string) {
      const rows = yield* sql`SELECT * FROM sessions WHERE session_id = ${sessionId} LIMIT 1`
      if (rows.length === 0) return Option.none()
      const decoded = decodeSessionDbRow(rows[0])
      return Option.map(decoded, toCatalogSessionRecord)
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.getSession"))
  )

  const listSessions = Effect.fn("SessionCatalog.listSessions")(
    function* (options: ListCatalogSessionsOptions = {}) {
      const limit = Math.max(1, Math.min(options.limit ?? 20, 5_000))
      const includeEmpty = options.includeEmpty === true ? 1 : 0
      const includeSubagents = options.includeSubagents === true ? 1 : 0
      const normalizedTag = options.tag ? normalizeSessionTag(options.tag) : ""
      const tagNeedle = normalizedTag.length > 0 ? `%"${normalizedTag}"%` : ""
      const parentFilter = options.parentSessionId?.trim() ?? ""

      const rows =
        options.cwd !== undefined
          ? yield* sql`
              SELECT *
                FROM sessions
               WHERE (${includeSubagents} = 1 OR is_subagent = 0)
                 AND cwd = ${options.cwd}
                 AND (${includeEmpty} = 1 OR turns > 0 OR session_name IS NOT NULL)
                 AND (${tagNeedle} = '' OR tags_json LIKE ${tagNeedle})
                 AND (${parentFilter} = '' OR parent_session_id = ${parentFilter})
               ORDER BY sort_ts_ms DESC, file_name DESC
               LIMIT ${limit}
            `
          : yield* sql`
              SELECT *
                FROM sessions
               WHERE (${includeSubagents} = 1 OR is_subagent = 0)
                 AND (${includeEmpty} = 1 OR turns > 0 OR session_name IS NOT NULL)
                 AND (${tagNeedle} = '' OR tags_json LIKE ${tagNeedle})
                 AND (${parentFilter} = '' OR parent_session_id = ${parentFilter})
               ORDER BY sort_ts_ms DESC, file_name DESC
               LIMIT ${limit}
            `

      const out: Array<CatalogSessionRecord> = []
      for (const raw of rows) {
        const decoded = decodeSessionDbRow(raw)
        if (Option.isSome(decoded)) {
          const rec = toCatalogSessionRecord(decoded.value)
          if (normalizedTag.length > 0 && !rec.tags.includes(normalizedTag)) continue
          out.push(rec)
        }
      }
      return out
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.listSessions"))
  )

  const getFileStates = Effect.fn("SessionCatalog.getFileStates")(
    function* () {
      const rows = yield* sql`
        SELECT session_id, file_path, cwd, file_mtime_ms, file_size_bytes, fts_indexed
          FROM sessions
      `
      const map = new Map<string, CatalogFileState>()
      for (const raw of rows) {
        const decoded = decodeFileStateRow(raw)
        if (Option.isSome(decoded)) {
          const val = decoded.value
          map.set(val.file_path, {
            sessionId: val.session_id,
            filePath: val.file_path,
            cwd: val.cwd,
            fileMtimeMs: toJsNumber(val.file_mtime_ms),
            fileSizeBytes: toJsNumber(val.file_size_bytes),
            ftsIndexed: toJsNumber(val.fts_indexed) !== 0
          })
        }
      }
      return map
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.getFileStates"))
  )

  const searchSessions = Effect.fn("SessionCatalog.searchSessions")(
    function* (options: SearchCatalogSessionsOptions) {
      const started = performance.now()
      const limit = Math.max(1, Math.min(options.limit ?? 20, 500))
      const includeSubagents = options.includeSubagents === true ? 1 : 0
      const parsed = parseCatalogSearchQuery(options.query)
      const explicitTag = options.tag ? normalizeSessionTag(options.tag) : ""
      const allRequiredTags = normalizeSessionTags([
        ...parsed.requiredTags,
        ...(explicitTag.length > 0 ? [explicitTag] : [])
      ])

      if (parsed.ftsQuery.length === 0 && allRequiredTags.length === 0) {
        return {
          query: options.query,
          normalizedFtsQuery: "",
          elapsedMs: performance.now() - started,
          hits: []
        } satisfies CatalogSearchResult
      }

      // Tag-only search (`#tag` or `tag:foo` with no FTS words)
      if (parsed.ftsQuery.length === 0) {
        const firstTag = allRequiredTags[0]!
        const likePattern = `%"${firstTag}"%`
        const rows =
          options.cwd !== undefined
            ? yield* sql`
                SELECT *
                  FROM sessions
                 WHERE (${includeSubagents} = 1 OR is_subagent = 0)
                   AND cwd = ${options.cwd}
                   AND tags_json LIKE ${likePattern}
                 ORDER BY sort_ts_ms DESC, file_name DESC
                 LIMIT ${limit * 2}
              `
            : yield* sql`
                SELECT *
                  FROM sessions
                 WHERE (${includeSubagents} = 1 OR is_subagent = 0)
                   AND tags_json LIKE ${likePattern}
                 ORDER BY sort_ts_ms DESC, file_name DESC
                 LIMIT ${limit * 2}
              `

        const hits: Array<CatalogSearchHit> = []
        for (const raw of rows) {
          const decoded = decodeSessionDbRow(raw)
          if (Option.isNone(decoded)) continue
          const session = toCatalogSessionRecord(decoded.value)
          if (!allRequiredTags.every((t) => session.tags.includes(t))) continue
          hits.push({
            session,
            rank: 0,
            matchedTurn: 0,
            matchedKind: "meta",
            preview: session.tags.map((t) => `#${t}`).join(" ")
          })
          if (hits.length >= limit) break
        }
        return {
          query: options.query,
          normalizedFtsQuery: "",
          elapsedMs: performance.now() - started,
          hits
        } satisfies CatalogSearchResult
      }

      const fetchLimit = allRequiredTags.length > 0 ? limit * 4 : limit
      const hasCwd = options.cwd !== undefined ? 1 : 0
      const cwdValue = options.cwd ?? ""

      const rows = yield* sql`
        WITH fts_hits AS MATERIALIZED (
          SELECT
            rowid,
            bm25(session_messages_fts, 10.0, 8.0, 3.0, 1.5, 2.0) AS rank_score
          FROM session_messages_fts
          WHERE session_messages_fts MATCH ${parsed.ftsQuery}
        ),
        grouped AS (
          SELECT
            e.session_id,
            MIN(fts_hits.rank_score) AS best_rank,
            e.turn_number AS matched_turn,
            e.entry_kind AS matched_kind,
            e.preview AS matched_preview
          FROM fts_hits
          JOIN session_fts_entries AS e ON e.rowid = fts_hits.rowid
          GROUP BY e.session_id
        )
        SELECT
          s.*,
          grouped.best_rank,
          grouped.matched_turn,
          grouped.matched_kind,
          grouped.matched_preview
        FROM grouped
        JOIN sessions AS s ON s.session_id = grouped.session_id
        WHERE (${includeSubagents} = 1 OR s.is_subagent = 0)
          AND (${hasCwd} = 0 OR s.cwd = ${cwdValue})
        ORDER BY grouped.best_rank ASC, s.sort_ts_ms DESC, s.file_name DESC
        LIMIT ${fetchLimit}
      `

      const hits: Array<CatalogSearchHit> = []
      for (const raw of rows) {
        const decoded = decodeSearchHitDbRow(raw)
        if (Option.isNone(decoded)) continue
        const row = decoded.value
        const session = toCatalogSessionRecord(row)
        if (
          allRequiredTags.length > 0 &&
          !allRequiredTags.every((t) => session.tags.includes(t))
        ) {
          continue
        }
        hits.push({
          session,
          rank: toJsNumber(row.best_rank),
          matchedTurn: toJsNumber(row.matched_turn),
          matchedKind: toCatalogEntryKind(row.matched_kind),
          preview: row.matched_preview
        })
        if (hits.length >= limit) break
      }

      return {
        query: options.query,
        normalizedFtsQuery: parsed.ftsQuery,
        elapsedMs: performance.now() - started,
        hits
      } satisfies CatalogSearchResult
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.searchSessions"))
  )

  const acquireClaim = Effect.fn("SessionCatalog.acquireClaim")(
    function* (input: AcquireSessionClaimInput) {
      const nowMs = input.nowMs ?? Date.now()
      const pid = input.pid ?? process.pid
      const staleAfterMs = input.staleAfterMs ?? DEFAULT_CLAIM_STALE_MS

      const outcome = yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`
            SELECT * FROM session_claims WHERE session_id = ${input.sessionId}
          `
          const existingOpt = rows.length > 0 ? decodeClaimDbRow(rows[0]) : Option.none()

          if (Option.isSome(existingOpt)) {
            const existing = toSessionClaimRecord(existingOpt.value)
            const isSameHolder = existing.holderId === input.holderId
            const isReleased = existing.status === "released"
            const isStale = nowMs - existing.heartbeatAtMs > staleAfterMs

            if (!isSameHolder && !isReleased && !isStale) {
              return {
                acquired: false,
                existing
              } satisfies AcquireSessionClaimOutcome
            }

            const claimedAtMs = isSameHolder && !isReleased ? existing.claimedAtMs : nowMs
            yield* sql`
              UPDATE session_claims
                 SET holder_id = ${input.holderId},
                     pid = ${pid},
                     claimed_at_ms = ${claimedAtMs},
                     heartbeat_at_ms = ${nowMs},
                     status = 'active'
               WHERE session_id = ${input.sessionId}
            `
            return {
              acquired: true,
              claim: {
                sessionId: input.sessionId,
                holderId: input.holderId,
                pid,
                claimedAtMs,
                heartbeatAtMs: nowMs,
                status: "active"
              },
              tookOverStale: !isSameHolder && !isReleased && isStale
            } satisfies AcquireSessionClaimOutcome
          }

          yield* sql`
            INSERT INTO session_claims (
              session_id,
              holder_id,
              pid,
              claimed_at_ms,
              heartbeat_at_ms,
              status
            ) VALUES (
              ${input.sessionId},
              ${input.holderId},
              ${pid},
              ${nowMs},
              ${nowMs},
              'active'
            )
          `
          return {
            acquired: true,
            claim: {
              sessionId: input.sessionId,
              holderId: input.holderId,
              pid,
              claimedAtMs: nowMs,
              heartbeatAtMs: nowMs,
              status: "active"
            },
            tookOverStale: false
          } satisfies AcquireSessionClaimOutcome
        })
      )
      maybeTightenSidecars()
      return outcome
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.acquireClaim"))
  )

  const heartbeatClaim = Effect.fn("SessionCatalog.heartbeatClaim")(
    function* (input: {
      readonly sessionId: string
      readonly holderId: string
      readonly nowMs?: number | undefined
      readonly status?: "active" | "draining" | undefined
    }) {
      const nowMs = input.nowMs ?? Date.now()
      const nextStatus = input.status ?? "active"
      const rows = yield* sql.withTransaction(
        sql`
          UPDATE session_claims
             SET heartbeat_at_ms = ${nowMs},
                 status = ${nextStatus}
           WHERE session_id = ${input.sessionId}
             AND holder_id = ${input.holderId}
             AND status != 'released'
           RETURNING session_id
        `
      )
      maybeTightenSidecars()
      return rows.length > 0
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.heartbeatClaim"))
  )

  const releaseClaim = Effect.fn("SessionCatalog.releaseClaim")(
    function* (input: { readonly sessionId: string; readonly holderId: string }) {
      const rows = yield* sql.withTransaction(
        sql`
          DELETE FROM session_claims
           WHERE session_id = ${input.sessionId}
             AND holder_id = ${input.holderId}
           RETURNING session_id
        `
      )
      maybeTightenSidecars()
      return rows.length > 0
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.releaseClaim"))
  )

  const getClaim = Effect.fn("SessionCatalog.getClaim")(
    function* (sessionId: string) {
      const rows = yield* sql`
        SELECT * FROM session_claims WHERE session_id = ${sessionId} LIMIT 1
      `
      if (rows.length === 0) return Option.none()
      return Option.map(decodeClaimDbRow(rows[0]), toSessionClaimRecord)
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.getClaim"))
  )

  const listActiveClaims = Effect.fn("SessionCatalog.listActiveClaims")(
    function* (options: { readonly nowMs?: number | undefined; readonly staleAfterMs?: number | undefined } = {}) {
      const nowMs = options.nowMs ?? Date.now()
      const staleAfterMs = options.staleAfterMs ?? DEFAULT_CLAIM_STALE_MS
      const minHeartbeat = nowMs - staleAfterMs
      const rows = yield* sql`
        SELECT *
          FROM session_claims
         WHERE status IN ('active', 'draining')
           AND heartbeat_at_ms >= ${minHeartbeat}
         ORDER BY claimed_at_ms ASC
      `
      const out: Array<SessionClaimRecord> = []
      for (const raw of rows) {
        const decoded = decodeClaimDbRow(raw)
        if (Option.isSome(decoded)) {
          out.push(toSessionClaimRecord(decoded.value))
        }
      }
      return out
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.listActiveClaims"))
  )

  const reapStaleClaims = Effect.fn("SessionCatalog.reapStaleClaims")(
    function* (options: { readonly nowMs?: number | undefined; readonly staleAfterMs?: number | undefined } = {}) {
      const nowMs = options.nowMs ?? Date.now()
      const staleAfterMs = options.staleAfterMs ?? DEFAULT_CLAIM_STALE_MS
      const cutoff = nowMs - staleAfterMs
      const rows = yield* sql.withTransaction(
        sql`
          DELETE FROM session_claims
           WHERE status = 'released'
              OR heartbeat_at_ms < ${cutoff}
           RETURNING session_id
        `
      )
      maybeTightenSidecars()
      return rows.length
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.reapStaleClaims"))
  )

  return SessionCatalogService.of({
    driver: SqliteDriver.driverName,
    dbPath,
    schemaInfo,
    upsertSession,
    upsertBatch,
    appendTurnEntries,
    renameSession,
    setSessionTags,
    recordFork,
    rewindSession,
    removeSession,
    removeSessionsByPaths,
    getSession,
    listSessions,
    getFileStates,
    searchSessions,
    acquireClaim,
    heartbeatClaim,
    releaseClaim,
    getClaim,
    listActiveClaims,
    reapStaleClaims
  })
})

export const sessionCatalogFromClientLayer = (
  dbPath = ":memory:"
): Layer.Layer<SessionCatalogService, never, SqlClient.SqlClient> =>
  Layer.effect(SessionCatalogService, makeSessionCatalogService(dbPath))

export interface SessionCatalogLayerOptions {
  readonly dbPath?: string | undefined
  readonly sessionsDir?: string | undefined
}

export function sessionCatalogLayer(
  options: SessionCatalogLayerOptions = {}
): Layer.Layer<SessionCatalogService> {
  return Layer.unwrap(
    Effect.sync(() => {
      const resolvedPath =
        options.dbPath !== undefined
          ? options.dbPath === ":memory:"
            ? ":memory:"
            : path.resolve(options.dbPath)
          : options.sessionsDir !== undefined
            ? resolveSessionCatalogDbPath(options.sessionsDir)
            : ":memory:"

      if (resolvedPath !== ":memory:") {
        restrictSqliteFilesToOwner(resolvedPath)
      }

      return sessionCatalogFromClientLayer(resolvedPath).pipe(
        Layer.provide(SqliteDriver.sqliteLayer({ filename: resolvedPath }))
      )
    })
  )
}

export function makeSessionCatalogNode(
  options: SessionCatalogLayerOptions = {}
): LayerNode.Provider<SessionCatalogService, never, GlobalTag, true> {
  return makeGlobalNode({
    service: SessionCatalogService,
    layer: sessionCatalogLayer(options),
    deps: []
  })
}

// ---------------------------------------------------------------------------
// Synchronous Managed Handle Cache (for `transcript.ts` sync call sites)
// ---------------------------------------------------------------------------

interface CachedSyncCatalogEntry {
  readonly dbPath: string
  readonly scope: Scope.Closeable
  readonly context: Context.Context<SessionCatalogService>
  readonly service: SessionCatalogServiceShape
  readonly ino: number
  readonly dev: number
}

const syncCatalogHandles = new Map<string, CachedSyncCatalogEntry>()
let syncExitHookRegistered = false

function closeEntrySafely(entry: CachedSyncCatalogEntry): void {
  try {
    Effect.runSync(Scope.close(entry.scope, Exit.void))
  } catch {
    // Ignore close errors on unlinked/corrupted DBs
  }
}

function ensureSyncExitHook(): void {
  if (syncExitHookRegistered) return
  syncExitHookRegistered = true
  process.once("exit", () => {
    closeSyncSessionCatalog()
  })
}

export function closeSyncSessionCatalog(dbPath?: string): void {
  if (dbPath !== undefined) {
    const key = dbPath === ":memory:" ? ":memory:" : path.resolve(dbPath)
    const entry = syncCatalogHandles.get(key)
    if (entry !== undefined) {
      syncCatalogHandles.delete(key)
      closeEntrySafely(entry)
    }
    return
  }
  for (const entry of [...syncCatalogHandles.values()]) {
    closeEntrySafely(entry)
  }
  syncCatalogHandles.clear()
}

export function isSqliteCorruptionError(error: unknown): boolean {
  const candidates: Array<unknown> = [error]
  if (error instanceof SessionCatalogError && error.cause !== undefined) {
    candidates.push(error.cause)
  }
  for (const item of [...candidates]) {
    if (SqlError.isSqlError(item)) {
      candidates.push(item.reason, item.reason.cause)
    } else if (typeof item === "object" && item !== null && "cause" in item) {
      candidates.push((item as { readonly cause?: unknown }).cause)
    }
  }

  for (const cand of candidates) {
    const code = SqliteDriver.resultCode(cand)
    if (code !== undefined) {
      const primary = code & 0xff
      // SQLITE_CORRUPT (11) or SQLITE_NOTADB (26)
      if (primary === 11 || primary === 26) return true
    }
    const msg =
      cand instanceof Error
        ? cand.message
        : typeof cand === "string"
          ? cand
          : ""
    if (/database disk image is malformed|file is not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg)) {
      return true
    }
  }
  return false
}

function purgeCorruptedDbFiles(resolvedPath: string): void {
  if (resolvedPath === ":memory:") return
  for (const candidate of [resolvedPath, `${resolvedPath}-wal`, `${resolvedPath}-shm`]) {
    try {
      fs.rmSync(candidate, { force: true })
    } catch {
      // ignore
    }
  }
}

function openFreshSyncCatalog(resolvedPath: string): CachedSyncCatalogEntry {
  ensureSyncExitHook()
  const scope = Scope.makeUnsafe()
  try {
    const context = Effect.runSync(
      Layer.buildWithScope(sessionCatalogLayer({ dbPath: resolvedPath }), scope)
    )
    const service = Context.get(context, SessionCatalogService)
    let ino = 0
    let dev = 0
    if (resolvedPath !== ":memory:") {
      const st = fs.statSync(resolvedPath)
      ino = st.ino
      dev = st.dev
    }
    const entry: CachedSyncCatalogEntry = {
      dbPath: resolvedPath,
      scope,
      context,
      service,
      ino,
      dev
    }
    syncCatalogHandles.set(resolvedPath, entry)
    return entry
  } catch (error) {
    try {
      Effect.runSync(Scope.close(scope, Exit.void))
    } catch {
      // ignore
    }
    throw error
  }
}

export function acquireSyncSessionCatalog(dbPath: string): SessionCatalogServiceShape {
  const resolvedPath = dbPath === ":memory:" ? ":memory:" : path.resolve(dbPath)
  const existing = syncCatalogHandles.get(resolvedPath)
  if (existing !== undefined) {
    if (resolvedPath === ":memory:") return existing.service
    try {
      const st = fs.statSync(resolvedPath)
      if (st.ino === existing.ino && st.dev === existing.dev && st.size > 0) {
        return existing.service
      }
    } catch {
      // File was deleted or became inaccessible — fall through to reopen & rebuild
    }
    syncCatalogHandles.delete(resolvedPath)
    closeEntrySafely(existing)
  }

  try {
    return openFreshSyncCatalog(resolvedPath).service
  } catch (error) {
    if (resolvedPath !== ":memory:" && isSqliteCorruptionError(error)) {
      purgeCorruptedDbFiles(resolvedPath)
      return openFreshSyncCatalog(resolvedPath).service
    }
    throw error
  }
}

/**
 * Runs a synchronous `SessionCatalogService` Effect against the cached SQLite catalog
 * for `dbPath`, automatically healing a corrupted `.sqlite` file once if encountered.
 */
export function runSyncWithSessionCatalog<A>(
  dbPath: string,
  run: (catalog: SessionCatalogServiceShape) => Effect.Effect<A, SessionCatalogError>
): A {
  const resolvedPath = dbPath === ":memory:" ? ":memory:" : path.resolve(dbPath)
  const catalog = acquireSyncSessionCatalog(resolvedPath)
  try {
    return Effect.runSync(run(catalog))
  } catch (error) {
    if (resolvedPath !== ":memory:" && isSqliteCorruptionError(error)) {
      closeSyncSessionCatalog(resolvedPath)
      purgeCorruptedDbFiles(resolvedPath)
      const rebuilt = acquireSyncSessionCatalog(resolvedPath)
      return Effect.runSync(run(rebuilt))
    }
    throw error
  }
}
