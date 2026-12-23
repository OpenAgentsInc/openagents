/**
 * Dual-projected SQLite session catalog, durable execution claims (`session_claims`),
 * and contentless `FTS5` search (`SessionCatalogService`) built on `@effect/sql` (`#sqlite`).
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
import * as Scope from "effect/Scope"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import { syncPersistenceRuntime } from "../../syncPersistenceLayer.ts"
import { applySessionCatalogMigrations, restrictSqliteFilesToOwner } from "./migrations.ts"
import {
  DEFAULT_CLAIM_STALE_MS,
  SessionCatalogError,
  SessionCatalogService,
  buildTurnSourceKey,
  decodeClaimDbRow,
  decodeFileStateRow,
  decodeSearchHitDbRow,
  decodeSessionDbRow,
  normalizeSessionTag,
  normalizeSessionTags,
  parseCatalogSearchQuery,
  redactCatalogSecrets,
  refreshSessionMetaFts,
  resolveSessionCatalogDbPath,
  toCatalogEntryKind,
  toCatalogSessionRecord,
  toJsNumber,
  toSessionClaimRecord,
  upsertFtsEntryRow,
  upsertSingleSessionTx,
  wrapCatalogError,
  type AcquireSessionClaimInput,
  type AcquireSessionClaimOutcome,
  type AppendCatalogTurnInput,
  type CatalogFileState,
  type CatalogSearchHit,
  type CatalogSearchResult,
  type CatalogSessionRecord,
  type ListCatalogSessionsOptions,
  type SearchCatalogSessionsOptions,
  type SessionCatalogServiceShape,
  type SessionClaimRecord,
  type UpsertCatalogSessionInput
} from "./sessionCatalogCodec.ts"

export * from "./sessionCatalogCodec.ts"

export interface CatalogSnippetSpan {
  readonly before: string
  readonly match: string
  readonly after: string
}

export interface SearchSessionsWithSnippetsOptions {
  readonly query: string
  readonly cwd?: string | undefined
  readonly limit?: number | undefined
  readonly includeArchived?: boolean | undefined
  readonly includeSubagents?: boolean | undefined
  readonly tag?: string | undefined
}

export interface CatalogSearchSnippetHit {
  readonly sessionId: string
  readonly catalogId: string
  readonly harness: string
  readonly title: string
  readonly updatedAtMs: number
  readonly archived: boolean
  readonly rank: number
  readonly snippet: CatalogSnippetSpan
  readonly turnIndex?: number | undefined
}

export interface SearchSessionsWithSnippetsResult {
  readonly query: string
  readonly normalizedFtsQuery: string
  readonly elapsedMs: number
  readonly hits: ReadonlyArray<CatalogSearchSnippetHit>
}

export interface SessionCatalogArchiveAndSearchExtension {
  readonly searchSessionsWithSnippets: (
    options: SearchSessionsWithSnippetsOptions
  ) => Effect.Effect<SearchSessionsWithSnippetsResult, SessionCatalogError>
  readonly setArchived: (
    sessionId: string,
    archived: boolean
  ) => Effect.Effect<boolean, SessionCatalogError>
  readonly bulkSetArchived: (
    sessionIds: ReadonlyArray<string>,
    archived: boolean
  ) => Effect.Effect<number, SessionCatalogError>
  readonly isArchived: (sessionId: string) => Effect.Effect<boolean, SessionCatalogError>
  readonly listArchivedIds: () => Effect.Effect<ReadonlyArray<string>, SessionCatalogError>
}

export type SessionCatalogWithSearchShape = SessionCatalogServiceShape &
  SessionCatalogArchiveAndSearchExtension

const DEFAULT_SNIPPET_RADIUS = 48

function extractRawQueryTerms(rawQuery: string): ReadonlyArray<string> {
  const stripped = rawQuery.replace(/(?:^|\s)(?:tag:|#)([A-Za-z0-9._/-]+)/g, " ")
  const operators = new Set(["AND", "OR", "NOT", "NEAR"])
  const seen = new Set<string>()
  const terms: Array<string> = []
  for (const part of stripped.split(/[^\p{L}\p{N}_]+/u)) {
    const clean = part.trim()
    if (clean.length === 0 || operators.has(clean)) continue
    const lower = clean.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    terms.push(clean)
    if (terms.length >= 12) break
  }
  return terms
}

/**
 * Extracts a secret-scrubbed `{ before, match, after }` snippet span centered on
 * the earliest query term occurrence in `rawText`.
 */
export function extractSnippetSpans(
  rawText: string,
  queryTerms: ReadonlyArray<string>,
  radius = DEFAULT_SNIPPET_RADIUS
): CatalogSnippetSpan {
  const scrubbed = redactCatalogSecrets(rawText)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()

  if (scrubbed.length === 0) {
    return { before: "", match: "", after: "" }
  }

  const lowerText = scrubbed.toLowerCase()
  let bestIndex = -1
  let bestLen = 0

  for (const term of queryTerms) {
    const lowerTerm = term.toLowerCase()
    if (lowerTerm.length === 0) continue
    const idx = lowerText.indexOf(lowerTerm)
    if (idx !== -1 && (bestIndex === -1 || idx < bestIndex || (idx === bestIndex && lowerTerm.length > bestLen))) {
      bestIndex = idx
      bestLen = lowerTerm.length
    }
  }

  if (bestIndex === -1) {
    const truncated =
      scrubbed.length > radius * 2 ? `${scrubbed.slice(0, radius * 2 - 1).trimEnd()}…` : scrubbed
    return { before: truncated, match: "", after: "" }
  }

  const rawStart = Math.max(0, bestIndex - radius)
  const rawEnd = Math.min(scrubbed.length, bestIndex + bestLen + radius)
  const prefix = rawStart > 0 ? "…" : ""
  const suffix = rawEnd < scrubbed.length ? "…" : ""

  return {
    before: `${prefix}${scrubbed.slice(rawStart, bestIndex)}`,
    match: scrubbed.slice(bestIndex, bestIndex + bestLen),
    after: `${scrubbed.slice(bestIndex + bestLen, rawEnd)}${suffix}`
  }
}

const ensureArchivedColumn = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const cols = yield* sql.unsafe("PRAGMA table_info(sessions)")
  const hasArchived = cols.some(
    (row) => typeof row === "object" && row !== null && "name" in row && row.name === "archived"
  )
  if (!hasArchived) {
    yield* sql.unsafe("ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0")
  }
  yield* sql.unsafe(
    "CREATE INDEX IF NOT EXISTS idx_sessions_archived_sort ON sessions(archived, sort_ts_ms DESC, file_name DESC)"
  )
})

const makeSessionCatalogService = Effect.fn("SessionCatalogService.make")(function* (
  dbPath: string
) {
  const sql = yield* SqlClient.SqlClient
  const schemaInfo = yield* applySessionCatalogMigrations(sql, dbPath).pipe(Effect.orDie)
  yield* ensureArchivedColumn(sql).pipe(Effect.orDie)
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
            const initialTurns = Math.max(input.maxTurnNumber ?? 0, input.turnsDelta ?? 0)
            const initialTokens = Math.max(0, input.totalTokens ?? input.tokensDelta ?? 0)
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
        if (allRequiredTags.length > 0 && !allRequiredTags.every((t) => session.tags.includes(t))) {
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
    function* (
      options: {
        readonly nowMs?: number | undefined
        readonly staleAfterMs?: number | undefined
      } = {}
    ) {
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
    function* (
      options: {
        readonly nowMs?: number | undefined
        readonly staleAfterMs?: number | undefined
      } = {}
    ) {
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

  const setArchived = Effect.fn("SessionCatalog.setArchived")(
    function* (sessionId: string, archived: boolean) {
      const flag = archived ? 1 : 0
      const rows = yield* sql.withTransaction(
        sql`
          UPDATE sessions
             SET archived = ${flag}
           WHERE session_id = ${sessionId}
           RETURNING session_id
        `
      )
      maybeTightenSidecars()
      return rows.length > 0
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.setArchived"))
  )

  const bulkSetArchived = Effect.fn("SessionCatalog.bulkSetArchived")(
    function* (sessionIds: ReadonlyArray<string>, archived: boolean) {
      if (sessionIds.length === 0) return 0
      const uniqueIds = [...new Set(sessionIds.map((id) => id.trim()).filter((id) => id.length > 0))]
      if (uniqueIds.length === 0) return 0
      const flag = archived ? 1 : 0
      const updated = yield* sql.withTransaction(
        Effect.gen(function* () {
          let total = 0
          for (let i = 0; i < uniqueIds.length; i += 100) {
            const chunk = uniqueIds.slice(i, i + 100)
            const rows = yield* sql`
              UPDATE sessions
                 SET archived = ${flag}
               WHERE ${sql.in("session_id", chunk)}
               RETURNING session_id
            `
            total += rows.length
          }
          return total
        })
      )
      maybeTightenSidecars()
      return updated
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.bulkSetArchived"))
  )

  const isArchived = Effect.fn("SessionCatalog.isArchived")(
    function* (sessionId: string) {
      const rows = yield* sql`
        SELECT archived FROM sessions WHERE session_id = ${sessionId} LIMIT 1
      `
      if (rows.length === 0) return false
      const row = rows[0] as { readonly archived?: number | bigint }
      return row.archived !== undefined && toJsNumber(row.archived) !== 0
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.isArchived"))
  )

  const listArchivedIds = Effect.fn("SessionCatalog.listArchivedIds")(
    function* () {
      const rows = yield* sql`
        SELECT session_id FROM sessions WHERE archived != 0 ORDER BY sort_ts_ms DESC
      `
      const out: Array<string> = []
      for (const raw of rows) {
        const rec = raw as { readonly session_id?: unknown }
        if (typeof rec.session_id === "string" && rec.session_id.length > 0) {
          out.push(rec.session_id)
        }
      }
      return out
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.listArchivedIds"))
  )

  const searchSessionsWithSnippets = Effect.fn("SessionCatalog.searchSessionsWithSnippets")(
    function* (options: SearchSessionsWithSnippetsOptions) {
      const started = performance.now()
      const limit = Math.max(1, Math.min(options.limit ?? 30, 500))
      const includeArchived = options.includeArchived === true ? 1 : 0
      const includeSubagents = options.includeSubagents === true ? 1 : 0
      const parsed = parseCatalogSearchQuery(options.query)
      const queryTerms = extractRawQueryTerms(options.query)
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
        } satisfies SearchSessionsWithSnippetsResult
      }

      if (parsed.ftsQuery.length === 0) {
        const firstTag = allRequiredTags[0]!
        const likePattern = `%"${firstTag}"%`
        const hasCwd = options.cwd !== undefined ? 1 : 0
        const cwdValue = options.cwd ?? ""
        const rows = yield* sql`
          SELECT *
            FROM sessions
           WHERE (${includeSubagents} = 1 OR is_subagent = 0)
             AND (${includeArchived} = 1 OR archived = 0)
             AND (${hasCwd} = 0 OR cwd = ${cwdValue})
             AND tags_json LIKE ${likePattern}
           ORDER BY sort_ts_ms DESC, file_name DESC
           LIMIT ${limit * 2}
        `
        const hits: Array<CatalogSearchSnippetHit> = []
        for (const raw of rows) {
          const decoded = decodeSessionDbRow(raw)
          if (Option.isNone(decoded)) continue
          const rec = toCatalogSessionRecord(decoded.value)
          if (!allRequiredTags.every((t) => rec.tags.includes(t))) continue
          const archivedFlag =
            toJsNumber((raw as { readonly archived?: number | bigint }).archived ?? 0) !== 0
          const tagText = rec.tags.map((t) => `#${t}`).join(" ")
          hits.push({
            sessionId: rec.sessionId,
            catalogId: rec.sessionId,
            harness: rec.provider,
            title: redactCatalogSecrets(rec.sessionName ?? (rec.firstPrompt || rec.fileName)),
            updatedAtMs: rec.sortTsMs,
            archived: archivedFlag,
            rank: 0,
            snippet: extractSnippetSpans(tagText, allRequiredTags)
          })
          if (hits.length >= limit) break
        }
        return {
          query: options.query,
          normalizedFtsQuery: "",
          elapsedMs: performance.now() - started,
          hits
        } satisfies SearchSessionsWithSnippetsResult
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
        ranked AS (
          SELECT
            e.session_id,
            fts_hits.rank_score,
            e.turn_number AS matched_turn,
            e.entry_kind AS matched_kind,
            e.preview AS matched_preview,
            ROW_NUMBER() OVER (PARTITION BY e.session_id ORDER BY fts_hits.rank_score ASC, e.turn_number ASC) AS rn
          FROM fts_hits
          JOIN session_fts_entries AS e ON e.rowid = fts_hits.rowid
        )
        SELECT
          s.*,
          s.archived AS row_archived,
          ranked.rank_score AS best_rank,
          ranked.matched_turn,
          ranked.matched_kind,
          ranked.matched_preview
        FROM ranked
        JOIN sessions AS s ON s.session_id = ranked.session_id
        WHERE ranked.rn = 1
          AND (${includeSubagents} = 1 OR s.is_subagent = 0)
          AND (${includeArchived} = 1 OR s.archived = 0)
          AND (${hasCwd} = 0 OR s.cwd = ${cwdValue})
        ORDER BY ranked.rank_score ASC, s.sort_ts_ms DESC, s.file_name DESC
        LIMIT ${fetchLimit}
      `

      const hits: Array<CatalogSearchSnippetHit> = []
      for (const raw of rows) {
        const decoded = decodeSearchHitDbRow(raw)
        if (Option.isNone(decoded)) continue
        const row = decoded.value
        const session = toCatalogSessionRecord(row)
        if (allRequiredTags.length > 0 && !allRequiredTags.every((t) => session.tags.includes(t))) {
          continue
        }
        const archivedFlag =
          toJsNumber((raw as { readonly row_archived?: number | bigint }).row_archived ?? 0) !== 0
        const matchedTurn = toJsNumber(row.matched_turn)
        const matchedKind = toCatalogEntryKind(row.matched_kind)
        const title = redactCatalogSecrets(
          session.sessionName ?? (session.firstPrompt || session.fileName)
        )
        const snippetSource =
          row.matched_preview.length > 0 ? row.matched_preview : title
        hits.push({
          sessionId: session.sessionId,
          catalogId: session.sessionId,
          harness: session.provider,
          title,
          updatedAtMs: session.sortTsMs,
          archived: archivedFlag,
          rank: toJsNumber(row.best_rank),
          snippet: extractSnippetSpans(snippetSource, queryTerms),
          ...(matchedKind !== "meta" && matchedTurn > 0 ? { turnIndex: matchedTurn } : {})
        })
        if (hits.length >= limit) break
      }

      return {
        query: options.query,
        normalizedFtsQuery: parsed.ftsQuery,
        elapsedMs: performance.now() - started,
        hits
      } satisfies SearchSessionsWithSnippetsResult
    },
    Effect.mapError(wrapCatalogError("SessionCatalog.searchSessionsWithSnippets"))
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
    reapStaleClaims,
    ...({
      searchSessionsWithSnippets,
      setArchived,
      bulkSetArchived,
      isArchived,
      listArchivedIds
    } satisfies SessionCatalogArchiveAndSearchExtension)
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
    syncPersistenceRuntime.runSync(Scope.close(entry.scope, Exit.void))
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
    const msg = cand instanceof Error ? cand.message : typeof cand === "string" ? cand : ""
    if (
      /database disk image is malformed|file is not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(
        msg
      )
    ) {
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
    const context = syncPersistenceRuntime.runSync(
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
      syncPersistenceRuntime.runSync(Scope.close(scope, Exit.void))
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
    return syncPersistenceRuntime.runSync(run(catalog))
  } catch (error) {
    if (resolvedPath !== ":memory:" && isSqliteCorruptionError(error)) {
      closeSyncSessionCatalog(resolvedPath)
      purgeCorruptedDbFiles(resolvedPath)
      const rebuilt = acquireSyncSessionCatalog(resolvedPath)
      return syncPersistenceRuntime.runSync(run(rebuilt))
    }
    throw error
  }
}

/**
 * Returns a typed view of `SessionCatalogServiceShape` exposing the FTS5 snippet search
 * and archive metadata helpers added for mobile Inbox search & archived threads (#15064).
 */
export function asSessionCatalogWithSearch(
  catalog: SessionCatalogServiceShape
): SessionCatalogWithSearchShape {
  return catalog as SessionCatalogWithSearchShape
}
