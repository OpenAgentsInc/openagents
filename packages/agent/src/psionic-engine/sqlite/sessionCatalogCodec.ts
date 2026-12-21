/**
 * Schemas, secret scrubbing, diacritic folding, FTS5 query parsing, row decoders,
 * and shared SQL upsert helpers for `SessionCatalogService`.
 */
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import type { AppliedCatalogSchemaInfo } from "./migrations.ts"

export const SESSION_CATALOG_FILENAME = ".session-catalog.sqlite"
export const MAX_FTS_COLUMN_CHARS = 64 * 1024
export const MAX_FTS_PREVIEW_CHARS = 180
export const DEFAULT_CLAIM_STALE_MS = 30_000

export function resolveSessionCatalogDbPath(sessionsDir: string): string {
  return path.join(path.resolve(sessionsDir), SESSION_CATALOG_FILENAME)
}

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

export function parseCatalogSearchQuery(rawQuery: string): ParsedCatalogQuery {
  const tagFilters: Array<string> = []
  const stripped = rawQuery.replace(
    /(?:^|\s)(?:tag:|#)([A-Za-z0-9._/-]+)/g,
    (_match, rawTag: string) => {
      const normalized = normalizeSessionTag(rawTag)
      if (normalized.length > 0) {
        tagFilters.push(normalized)
      }
      return " "
    }
  )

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
    tokens.length === 0 ? "" : tokens.map((tok) => `"${tok.replaceAll('"', '""')}"*`).join(" AND ")

  return {
    ftsQuery,
    requiredTags: normalizeSessionTags(tagFilters)
  }
}

export function compactPreview(raw: string): string {
  const collapsed = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  if (collapsed.length <= MAX_FTS_PREVIEW_CHARS) return collapsed
  return `${collapsed.slice(0, MAX_FTS_PREVIEW_CHARS - 1).trimEnd()}…`
}

export function prepareFtsField(raw: string | undefined): {
  readonly scrubbed: string
  readonly indexed: string
} {
  if (!raw || raw.length === 0) return { scrubbed: "", indexed: "" }
  const sliced = raw.length > MAX_FTS_COLUMN_CHARS ? raw.slice(0, MAX_FTS_COLUMN_CHARS) : raw
  const scrubbed = redactCatalogSecrets(sliced)
  const indexed = foldCatalogSearchText(scrubbed)
  return { scrubbed, indexed }
}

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

export const TagsArrayFromJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String))
export const decodeTagsJson = Schema.decodeUnknownOption(TagsArrayFromJsonSchema)

export const SqlNumericSchema = Schema.Union([Schema.Number, Schema.BigInt])

export function toJsNumber(value: number | bigint): number {
  return typeof value === "bigint" ? Number(value) : value
}

export const RawSessionDbRowSchema = Schema.Struct({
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

export const RawSearchHitDbRowSchema = RawSessionDbRowSchema.pipe(
  Schema.fieldsAssign({
    best_rank: SqlNumericSchema,
    matched_turn: SqlNumericSchema,
    matched_kind: Schema.String,
    matched_preview: Schema.String
  })
)

export const RawFileStateRowSchema = Schema.Struct({
  session_id: Schema.String,
  file_path: Schema.String,
  cwd: Schema.String,
  file_mtime_ms: SqlNumericSchema,
  file_size_bytes: SqlNumericSchema,
  fts_indexed: SqlNumericSchema
})

export const RawRowIdSchema = Schema.Struct({
  rowid: SqlNumericSchema
})

export const RawClaimDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  holder_id: Schema.String,
  pid: SqlNumericSchema,
  claimed_at_ms: SqlNumericSchema,
  heartbeat_at_ms: SqlNumericSchema,
  status: SessionClaimStatus
})

export const decodeSessionDbRow = Schema.decodeUnknownOption(RawSessionDbRowSchema)
export const decodeSearchHitDbRow = Schema.decodeUnknownOption(RawSearchHitDbRowSchema)
export const decodeFileStateRow = Schema.decodeUnknownOption(RawFileStateRowSchema)
export const decodeRowId = Schema.decodeUnknownOption(RawRowIdSchema)
export const decodeClaimDbRow = Schema.decodeUnknownOption(RawClaimDbRowSchema)

export function toCatalogSessionRecord(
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

export function toSessionClaimRecord(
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

export function toCatalogEntryKind(raw: string): CatalogEntryKind {
  if (raw === "meta" || raw === "user" || raw === "assistant" || raw === "compaction") {
    return raw
  }
  return "user"
}

export function wrapCatalogError(operation: string) {
  return (cause: unknown): SessionCatalogError =>
    cause instanceof SessionCatalogError
      ? cause
      : new SessionCatalogError({
          operation,
          detail: cause instanceof Error ? cause.message : String(cause),
          cause
        })
}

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

export interface FtsRowPayload {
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

export const upsertFtsEntryRow = Effect.fnUntraced(function* (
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
    fUser.scrubbed || fAssistant.scrubbed || fSummary.scrubbed || fTitle.scrubbed || fTags.scrubbed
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

export const refreshSessionMetaFts = Effect.fnUntraced(function* (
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

export function buildTurnSourceKey(
  sessionId: string,
  entry: CatalogFtsTurnEntry,
  index: number
): string {
  const suffix = entry.subKey ?? String(index)
  return `${sessionId}:t${entry.turnNumber}:${entry.entryKind}:${suffix}`
}

export const upsertSingleSessionTx = Effect.fnUntraced(function* (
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
    input.sortTsMs ?? (fileMtimeMs > 0 ? fileMtimeMs : Date.parse(input.updatedAt) || Date.now())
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

  yield* sql`
    DELETE FROM sessions WHERE file_path = ${filePath} AND session_id != ${input.sessionId}
  `

  const effectiveTags = normalizedTags ?? existingRecord?.tags ?? []
  const tagsJson = JSON.stringify(effectiveTags)
  const effectiveParent =
    input.parentSessionId !== undefined
      ? parentSessionId
      : (existingRecord?.parentSessionId ?? null)
  const effectiveFtsIndexed = ftsIndexed === 1 || existingRecord?.ftsIndexed === true ? 1 : 0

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
