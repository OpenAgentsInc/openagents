/**
 * Pure Effect v4 SQLite store (`daemon_sessions`, `daemon_session_events`,
 * `daemon_pending_approvals`, `daemon_command_receipts`) for `SessionHost` (`#15034`).
 *
 * Strictly `0` `Effect.run*` / `ManagedRuntime.make` escapes (`check-thin-core.mjs`).
 */
import fs from "node:fs"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as SqlClient from "effect/sql/SqlClient"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import type {
  PsionicEngineServices,
  SessionEventBusShape,
  SessionRunnerShape,
  TaskRuntime,
  TaskState
} from "../psionic-engine/index.ts"
import {
  applySessionCatalogMigrations,
  restrictSqliteFilesToOwner,
  sqliteLayer
} from "../psionic-engine/sqlite/index.ts"
import {
  ApprovalDecisionSchema,
  SessionLogEventType,
  type ApprovalRequestSnapshot,
  type SessionLogEntry,
  type SessionLogEventType as SessionLogEventTypeValue
} from "../protocol/events.ts"
import {
  SessionStatusSchema,
  type CreateSessionRequest,
  type PromptSessionRequest,
  type SessionStatus,
  type SessionSummaryInfo,
  type SessionTaskSummary
} from "../protocol/session.ts"
import { isPlaceholderSessionTitle } from "./sessionTitle.ts"
import type { ApprovalSettlementResult, PsionicSessionInstance } from "./sessionTypes.ts"

const SqlNumericSchema = Schema.Union([Schema.Number, Schema.BigInt])

function toJsNumber(value: number | bigint): number {
  return typeof value === "bigint" ? Number(value) : value
}

export interface PersistedDriverMetaEnvelope {
  readonly protocol?: string | undefined
  readonly contextLimit?: number | undefined
  readonly systemPrompt?: string | undefined
  readonly headless?: boolean | undefined
  readonly maxEventBufferSize?: number | undefined
  readonly driverMeta?: Readonly<Record<string, unknown>> | undefined
}

const PersistedDriverMetaEnvelopeSchema = Schema.Struct({
  protocol: Schema.optional(Schema.String),
  contextLimit: Schema.optional(Schema.Number),
  systemPrompt: Schema.optional(Schema.String),
  headless: Schema.optional(Schema.Boolean),
  maxEventBufferSize: Schema.optional(Schema.Number),
  driverMeta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})
const decodeDriverMetaOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedDriverMetaEnvelopeSchema)
)

const PersistedApprovalSettlementSchema = Schema.Struct({
  approvalID: Schema.String,
  decision: ApprovalDecisionSchema,
  source: Schema.String,
  feedback: Schema.optional(Schema.String),
  answers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  settledAt: Schema.String
})
const decodeApprovalSettlementOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedApprovalSettlementSchema)
)

const RawJsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeRawJsonObject = Schema.decodeUnknownOption(RawJsonObjectSchema)

const RawDaemonSessionDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  title: Schema.String,
  cwd: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  base_url: Schema.String,
  permission_mode: Schema.String,
  reasoning_effort: Schema.NullOr(Schema.String),
  status: SessionStatusSchema,
  turns: SqlNumericSchema,
  respawn_count: SqlNumericSchema,
  latest_seq: SqlNumericSchema,
  total_input_tokens: SqlNumericSchema,
  total_output_tokens: SqlNumericSchema,
  transcript_path: Schema.NullOr(Schema.String),
  driver_kind: Schema.String,
  driver_meta_json: Schema.NullOr(Schema.String),
  last_error: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String
})
const decodeDaemonSessionRow = Schema.decodeUnknownOption(RawDaemonSessionDbRowSchema)

const RawDaemonEventDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  seq: SqlNumericSchema,
  timestamp: Schema.String,
  type: SessionLogEventType,
  payload_json: Schema.String
})
const decodeDaemonEventRow = Schema.decodeUnknownOption(RawDaemonEventDbRowSchema)

const RawDaemonApprovalDbRowSchema = Schema.Struct({
  approval_id: Schema.String,
  session_id: Schema.String,
  tool_name: Schema.String,
  summary: Schema.String,
  raw_args: Schema.String,
  reason: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "settled", "aborted"]),
  decision_json: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  settled_at: Schema.NullOr(Schema.String)
})
const decodeDaemonApprovalRow = Schema.decodeUnknownOption(RawDaemonApprovalDbRowSchema)

const RawDaemonReceiptDbRowSchema = Schema.Struct({
  session_id: Schema.String,
  client_message_id: Schema.String,
  turn_number: SqlNumericSchema,
  start_seq: SqlNumericSchema,
  accepted_at: Schema.String
})
const decodeDaemonReceiptRow = Schema.decodeUnknownOption(RawDaemonReceiptDbRowSchema)

export interface PersistedDaemonSessionRow {
  readonly sessionId: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly baseUrl: string
  readonly permissionMode: string
  readonly reasoningEffort?: string | undefined
  readonly status: SessionStatus
  readonly turns: number
  readonly respawnCount: number
  readonly latestSeq: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly transcriptPath?: string | undefined
  readonly driverKind: string
  readonly metaEnvelope?: PersistedDriverMetaEnvelope | undefined
  readonly lastError?: string | undefined
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PersistedDaemonApprovalRecord {
  readonly snapshot: ApprovalRequestSnapshot
  readonly status: "pending" | "settled" | "aborted"
  readonly settlement?: ApprovalSettlementResult | undefined
  readonly settledAt?: string | undefined
}

export interface DaemonCommandReceiptRecord {
  readonly sessionId: string
  readonly clientMessageId: string
  readonly turnNumber: number
  readonly startSeq: number
  readonly acceptedAt: string
}

export interface BootRehydratedDaemonSession {
  readonly row: PersistedDaemonSessionRow
  readonly bufferedEvents: ReadonlyArray<SessionLogEntry>
  readonly approvals: ReadonlyArray<PersistedDaemonApprovalRecord>
  readonly receipts: ReadonlyArray<DaemonCommandReceiptRecord>
}

export interface SessionHostStoreShape {
  readonly loadBootSessions: (
    defaultMaxBufferSize: number
  ) => Effect.Effect<ReadonlyArray<BootRehydratedDaemonSession>>
  readonly recoverOrphanedSessionOnBoot: (input: {
    readonly session: PersistedDaemonSessionRow
    readonly abortedEvent: SessionLogEntry
    readonly settledAt: string
  }) => Effect.Effect<void>
  readonly upsertSession: (row: PersistedDaemonSessionRow) => Effect.Effect<void>
  readonly appendEvent: (input: {
    readonly session: PersistedDaemonSessionRow
    readonly entry: SessionLogEntry
    readonly maxEventBufferSize: number
  }) => Effect.Effect<void>
  readonly recordPendingApproval: (input: {
    readonly session: PersistedDaemonSessionRow
    readonly approval: ApprovalRequestSnapshot
    readonly event: SessionLogEntry
    readonly maxEventBufferSize: number
  }) => Effect.Effect<void>
  readonly settleApproval: (input: {
    readonly session: PersistedDaemonSessionRow
    readonly approvalId: string
    readonly status: "settled" | "aborted"
    readonly settlement: ApprovalSettlementResult
    readonly event?: SessionLogEntry | undefined
    readonly maxEventBufferSize: number
  }) => Effect.Effect<void>
  readonly abortPendingApprovals: (sessionId: string, settledAt: string) => Effect.Effect<void>
  readonly getCommandReceipt: (
    sessionId: string,
    clientMessageId: string
  ) => Effect.Effect<Option.Option<DaemonCommandReceiptRecord>>
  readonly admitPromptTurn: (input: {
    readonly session: PersistedDaemonSessionRow
    readonly clientMessageId?: string | undefined
    readonly startEvent: SessionLogEntry
    readonly acceptedAt: string
    readonly maxEventBufferSize: number
  }) => Effect.Effect<
    | { readonly admitted: true }
    | { readonly admitted: false; readonly existing: DaemonCommandReceiptRecord }
  >
  readonly recordCommandReceipt: (
    receipt: DaemonCommandReceiptRecord
  ) => Effect.Effect<DaemonCommandReceiptRecord>
  readonly removeSession: (sessionId: string) => Effect.Effect<void>
  readonly flushMaintenance: () => Effect.Effect<void>
}

export function buildCreateRequestFromPersistedRow(
  row: PersistedDaemonSessionRow
): CreateSessionRequest {
  const env = row.metaEnvelope
  return {
    sessionID: row.sessionId,
    title: row.title,
    cwd: row.cwd,
    model: row.model,
    provider: row.provider,
    baseUrl: row.baseUrl,
    permissionMode: row.permissionMode,
    ...(row.reasoningEffort !== undefined ? { reasoningEffort: row.reasoningEffort } : {}),
    ...(row.transcriptPath !== undefined ? { transcriptPath: row.transcriptPath } : {}),
    driverKind: row.driverKind,
    ...(env?.protocol !== undefined ? { protocol: env.protocol } : {}),
    ...(env?.contextLimit !== undefined ? { contextLimit: env.contextLimit } : {}),
    ...(env?.systemPrompt !== undefined ? { systemPrompt: env.systemPrompt } : {}),
    ...(env?.headless !== undefined ? { headless: env.headless } : {}),
    ...(env?.maxEventBufferSize !== undefined
      ? { maxEventBufferSize: env.maxEventBufferSize }
      : {}),
    ...(env?.driverMeta !== undefined ? { driverMeta: env.driverMeta } : {})
  }
}

function serializeEventPayload(entry: SessionLogEntry): string {
  const { seq: _seq, sessionID: _sid, timestamp: _ts, type: _type, ...rest } = entry
  return JSON.stringify(rest)
}

function deserializeSessionLogEntry(
  raw: Schema.Schema.Type<typeof RawDaemonEventDbRowSchema>
): SessionLogEntry {
  const extraOpt = decodeRawJsonObject(raw.payload_json)
  const extra = Option.isSome(extraOpt) ? extraOpt.value : {}
  return {
    ...(extra as Omit<SessionLogEntry, "seq" | "sessionID" | "timestamp" | "type">),
    seq: toJsNumber(raw.seq),
    sessionID: raw.session_id,
    timestamp: raw.timestamp,
    type: raw.type
  }
}

function toPersistedSessionRow(
  raw: Schema.Schema.Type<typeof RawDaemonSessionDbRowSchema>
): PersistedDaemonSessionRow {
  const envOpt =
    raw.driver_meta_json !== null ? decodeDriverMetaOption(raw.driver_meta_json) : Option.none()
  return {
    sessionId: raw.session_id,
    title: raw.title,
    cwd: raw.cwd,
    model: raw.model,
    provider: raw.provider,
    baseUrl: raw.base_url,
    permissionMode: raw.permission_mode,
    ...(raw.reasoning_effort !== null ? { reasoningEffort: raw.reasoning_effort } : {}),
    status: raw.status,
    turns: toJsNumber(raw.turns),
    respawnCount: toJsNumber(raw.respawn_count),
    latestSeq: toJsNumber(raw.latest_seq),
    totalInputTokens: toJsNumber(raw.total_input_tokens),
    totalOutputTokens: toJsNumber(raw.total_output_tokens),
    ...(raw.transcript_path !== null ? { transcriptPath: raw.transcript_path } : {}),
    driverKind: raw.driver_kind || "psionic",
    ...(Option.isSome(envOpt) ? { metaEnvelope: envOpt.value } : {}),
    ...(raw.last_error !== null ? { lastError: raw.last_error } : {}),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at
  }
}

function toPersistedApprovalRecord(
  raw: Schema.Schema.Type<typeof RawDaemonApprovalDbRowSchema>
): PersistedDaemonApprovalRecord {
  const kind =
    raw.kind === "permission" || raw.kind === "question" || raw.kind === "plan"
      ? raw.kind
      : undefined
  const snapshot: ApprovalRequestSnapshot = {
    approvalID: raw.approval_id,
    sessionID: raw.session_id,
    toolName: raw.tool_name,
    summary: raw.summary,
    rawArgs: raw.raw_args,
    ...(raw.reason !== null ? { reason: raw.reason } : {}),
    ...(kind !== undefined ? { kind } : {}),
    createdAt: raw.created_at
  }
  const settlementOpt =
    raw.decision_json !== null ? decodeApprovalSettlementOption(raw.decision_json) : Option.none()
  return {
    snapshot,
    status: raw.status,
    ...(Option.isSome(settlementOpt) ? { settlement: settlementOpt.value } : {}),
    ...(raw.settled_at !== null ? { settledAt: raw.settled_at } : {})
  }
}

function toReceiptRecord(
  raw: Schema.Schema.Type<typeof RawDaemonReceiptDbRowSchema>
): DaemonCommandReceiptRecord {
  return {
    sessionId: raw.session_id,
    clientMessageId: raw.client_message_id,
    turnNumber: toJsNumber(raw.turn_number),
    startSeq: toJsNumber(raw.start_seq),
    acceptedAt: raw.accepted_at
  }
}

export const noopSessionHostStore: SessionHostStoreShape = {
  loadBootSessions: () => Effect.succeed([]),
  recoverOrphanedSessionOnBoot: () => Effect.void,
  upsertSession: () => Effect.void,
  appendEvent: () => Effect.void,
  recordPendingApproval: () => Effect.void,
  settleApproval: () => Effect.void,
  abortPendingApprovals: () => Effect.void,
  getCommandReceipt: () => Effect.succeed(Option.none()),
  admitPromptTurn: () => Effect.succeed({ admitted: true as const }),
  recordCommandReceipt: (receipt) => Effect.succeed(receipt),
  removeSession: () => Effect.void,
  flushMaintenance: () => Effect.void
}

export const makeSqliteSessionHostStore = Effect.fn("PsionicServer.SessionHostStore.make")(
  function* (rawDbPath: string): Effect.fn.Return<SessionHostStoreShape, never, Scope.Scope> {
    const dbPath = rawDbPath === ":memory:" ? ":memory:" : path.resolve(rawDbPath)
    if (dbPath !== ":memory:") {
      restrictSqliteFilesToOwner(dbPath)
    }

    const hostScope = yield* Scope.Scope
    const sqlScope = yield* Scope.make()
    const sqlCtx = yield* Layer.buildWithScope(
      sqliteLayer({ filename: dbPath }),
      sqlScope
    ).pipe(withoutParentSpan)
    const sql = Context.get(sqlCtx, SqlClient.SqlClient)

    yield* applySessionCatalogMigrations(sql, dbPath).pipe(Effect.orDie)

    let sidecarsTightened = dbPath === ":memory:"
    const maybeTightenSidecars = (): void => {
      if (sidecarsTightened || dbPath === ":memory:") return
      if (fs.existsSync(`${dbPath}-wal`)) {
        restrictSqliteFilesToOwner(dbPath)
        sidecarsTightened = true
      }
    }

    const pendingPrunes = new Map<string, number>()
    const unprunedCounts = new Map<string, number>()
    let pruneFiber: Fiber.Fiber<void, never> | undefined
    let storeClosed = false

    const runCoalescedPrunes: Effect.Effect<void> = Effect.gen(function* () {
      while (!storeClosed && pendingPrunes.size > 0) {
        const snapshot = [...pendingPrunes.entries()]
        pendingPrunes.clear()
        for (const [sessionId, cutoffSeq] of snapshot) {
          if (cutoffSeq <= 0) continue
          yield* sql`
            DELETE FROM daemon_session_events
             WHERE session_id = ${sessionId}
               AND seq <= ${cutoffSeq}
          `.pipe(Effect.ignore)
        }
      }
    })

    const triggerBackgroundPrune = (): void => {
      if (storeClosed || pruneFiber !== undefined || pendingPrunes.size === 0) return
      // Schedule prune on next SQL write via flushMaintenance or inline batch below
    }

    yield* Scope.addFinalizer(
      hostScope,
      Effect.gen(function* () {
        if (pruneFiber !== undefined) {
          yield* Fiber.await(pruneFiber).pipe(Effect.ignore)
          pruneFiber = undefined
        }
        yield* runCoalescedPrunes
        storeClosed = true
        yield* Scope.close(sqlScope, Exit.void).pipe(Effect.ignore)
      })
    )

    const maybeFlushScheduledPrunesEffect = Effect.gen(function* () {
      if (storeClosed || pruneFiber !== undefined || pendingPrunes.size === 0) return
      const f = yield* runCoalescedPrunes.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            pruneFiber = undefined
          })
        ),
        withoutParentSpan,
        Effect.forkIn(sqlScope)
      )
      pruneFiber = f
    })

    const maybeSchedulePrune = (
      sessionId: string,
      entry: SessionLogEntry,
      maxEventBufferSize: number
    ): boolean => {
      const cap = Math.max(16, maxEventBufferSize)
      if (entry.seq <= cap) return false
      const cutoffSeq = entry.seq - cap
      const prevCutoff = pendingPrunes.get(sessionId) ?? 0
      if (cutoffSeq > prevCutoff) {
        pendingPrunes.set(sessionId, cutoffSeq)
      }
      const nextCount = (unprunedCounts.get(sessionId) ?? 0) + 1
      const batchThreshold = Math.max(8, Math.min(256, Math.floor(cap / 4)))
      const isTurnBoundary =
        entry.type === "turn_complete" ||
        entry.type === "turn_aborted" ||
        entry.type === "turn_error"
      if (nextCount >= batchThreshold || isTurnBoundary) {
        unprunedCounts.set(sessionId, 0)
        triggerBackgroundPrune()
        return true
      }
      unprunedCounts.set(sessionId, nextCount)
      return false
    }

    const upsertSessionSql = (row: PersistedDaemonSessionRow) => {
      const metaJson =
        row.metaEnvelope !== undefined ? JSON.stringify(row.metaEnvelope) : null
      return sql`
        INSERT INTO daemon_sessions (
          session_id,
          title,
          cwd,
          model,
          provider,
          base_url,
          permission_mode,
          reasoning_effort,
          status,
          turns,
          respawn_count,
          latest_seq,
          total_input_tokens,
          total_output_tokens,
          transcript_path,
          driver_kind,
          driver_meta_json,
          last_error,
          created_at,
          updated_at
        ) VALUES (
          ${row.sessionId},
          ${row.title},
          ${row.cwd},
          ${row.model},
          ${row.provider},
          ${row.baseUrl},
          ${row.permissionMode},
          ${row.reasoningEffort ?? null},
          ${row.status},
          ${row.turns},
          ${row.respawnCount},
          ${row.latestSeq},
          ${row.totalInputTokens},
          ${row.totalOutputTokens},
          ${row.transcriptPath ?? null},
          ${row.driverKind},
          ${metaJson},
          ${row.lastError ?? null},
          ${row.createdAt},
          ${row.updatedAt}
        )
        ON CONFLICT(session_id) DO UPDATE SET
          title = excluded.title,
          cwd = excluded.cwd,
          model = excluded.model,
          provider = excluded.provider,
          base_url = excluded.base_url,
          permission_mode = excluded.permission_mode,
          reasoning_effort = excluded.reasoning_effort,
          status = excluded.status,
          turns = excluded.turns,
          respawn_count = excluded.respawn_count,
          latest_seq = MAX(daemon_sessions.latest_seq, excluded.latest_seq),
          total_input_tokens = excluded.total_input_tokens,
          total_output_tokens = excluded.total_output_tokens,
          transcript_path = COALESCE(excluded.transcript_path, daemon_sessions.transcript_path),
          driver_kind = excluded.driver_kind,
          driver_meta_json = excluded.driver_meta_json,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at
      `
    }

    const insertEventSql = (entry: SessionLogEntry) => {
      const payloadJson = serializeEventPayload(entry)
      return sql`
        INSERT OR REPLACE INTO daemon_session_events (
          session_id,
          seq,
          timestamp,
          type,
          payload_json
        ) VALUES (
          ${entry.sessionID},
          ${entry.seq},
          ${entry.timestamp},
          ${entry.type},
          ${payloadJson}
        )
      `
    }

    return {
      loadBootSessions: (defaultMaxBufferSize) =>
        Effect.gen(function* () {
          if (storeClosed) return []
          const sessionRowsRaw = yield* sql`
            SELECT * FROM daemon_sessions ORDER BY created_at ASC, session_id ASC
          `.pipe(Effect.orElseSucceed(() => []))
          if (sessionRowsRaw.length === 0) return []

          const approvalsBySession = new Map<string, Array<PersistedDaemonApprovalRecord>>()
          const approvalRowsRaw = yield* sql`
            SELECT * FROM daemon_pending_approvals ORDER BY created_at ASC
          `.pipe(Effect.orElseSucceed(() => []))
          for (const raw of approvalRowsRaw) {
            const decoded = decodeDaemonApprovalRow(raw)
            if (Option.isSome(decoded)) {
              const rec = toPersistedApprovalRecord(decoded.value)
              const list = approvalsBySession.get(rec.snapshot.sessionID) ?? []
              list.push(rec)
              approvalsBySession.set(rec.snapshot.sessionID, list)
            }
          }

          const receiptsBySession = new Map<string, Array<DaemonCommandReceiptRecord>>()
          const receiptRowsRaw = yield* sql`
            SELECT * FROM daemon_command_receipts ORDER BY accepted_at ASC
          `.pipe(Effect.orElseSucceed(() => []))
          for (const raw of receiptRowsRaw) {
            const decoded = decodeDaemonReceiptRow(raw)
            if (Option.isSome(decoded)) {
              const rec = toReceiptRecord(decoded.value)
              const list = receiptsBySession.get(rec.sessionId) ?? []
              list.push(rec)
              receiptsBySession.set(rec.sessionId, list)
            }
          }

          const out: Array<BootRehydratedDaemonSession> = []
          for (const raw of sessionRowsRaw) {
            const decoded = decodeDaemonSessionRow(raw)
            if (Option.isNone(decoded)) continue
            const row = toPersistedSessionRow(decoded.value)
            const maxBuf = Math.max(
              16,
              row.metaEnvelope?.maxEventBufferSize ?? defaultMaxBufferSize
            )
            const eventRowsDesc = yield* sql`
              SELECT * FROM daemon_session_events
               WHERE session_id = ${row.sessionId}
               ORDER BY seq DESC
               LIMIT ${maxBuf}
            `.pipe(Effect.orElseSucceed(() => []))

            const bufferedEvents: Array<SessionLogEntry> = []
            for (let i = eventRowsDesc.length - 1; i >= 0; i -= 1) {
              const evOpt = decodeDaemonEventRow(eventRowsDesc[i])
              if (Option.isSome(evOpt)) {
                bufferedEvents.push(deserializeSessionLogEntry(evOpt.value))
              }
            }

            out.push({
              row,
              bufferedEvents,
              approvals: approvalsBySession.get(row.sessionId) ?? [],
              receipts: receiptsBySession.get(row.sessionId) ?? []
            })
          }
          return out
        }),

      recoverOrphanedSessionOnBoot: (input) =>
        storeClosed
          ? Effect.void
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* sql`
                    UPDATE daemon_pending_approvals
                       SET status = 'aborted',
                           settled_at = ${input.settledAt}
                     WHERE session_id = ${input.session.sessionId}
                       AND status = 'pending'
                  `
                  yield* insertEventSql(input.abortedEvent)
                  yield* upsertSessionSql(input.session)
                })
              )
              .pipe(
                Effect.tap(() => Effect.sync(maybeTightenSidecars)),
                Effect.orDie
              ),

      upsertSession: (row) =>
        storeClosed
          ? Effect.void
          : upsertSessionSql(row).pipe(
              Effect.tap(() => Effect.sync(maybeTightenSidecars)),
              Effect.asVoid,
              Effect.orDie
            ),

      appendEvent: (input) =>
        storeClosed
          ? Effect.void
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* insertEventSql(input.entry)
                  yield* upsertSessionSql(input.session)
                })
              )
              .pipe(
                Effect.flatMap(() => {
                  maybeTightenSidecars()
                  return maybeSchedulePrune(
                    input.session.sessionId,
                    input.entry,
                    input.maxEventBufferSize
                  )
                    ? maybeFlushScheduledPrunesEffect
                    : Effect.void
                }),
                Effect.asVoid,
                Effect.orDie
              ),

      recordPendingApproval: (input) =>
        storeClosed
          ? Effect.void
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  const snap = input.approval
                  yield* sql`
                    INSERT OR REPLACE INTO daemon_pending_approvals (
                      approval_id,
                      session_id,
                      tool_name,
                      summary,
                      raw_args,
                      reason,
                      kind,
                      status,
                      decision_json,
                      created_at,
                      settled_at
                    ) VALUES (
                      ${snap.approvalID},
                      ${snap.sessionID},
                      ${snap.toolName},
                      ${snap.summary},
                      ${snap.rawArgs},
                      ${snap.reason ?? null},
                      ${snap.kind ?? null},
                      'pending',
                      ${null},
                      ${snap.createdAt},
                      ${null}
                    )
                  `
                  yield* insertEventSql(input.event)
                  yield* upsertSessionSql(input.session)
                })
              )
              .pipe(
                Effect.flatMap(() => {
                  maybeTightenSidecars()
                  return maybeSchedulePrune(
                    input.session.sessionId,
                    input.event,
                    input.maxEventBufferSize
                  )
                    ? maybeFlushScheduledPrunesEffect
                    : Effect.void
                }),
                Effect.asVoid,
                Effect.orDie
              ),

      settleApproval: (input) =>
        storeClosed
          ? Effect.void
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  const decisionJson = JSON.stringify(input.settlement)
                  yield* sql`
                    UPDATE daemon_pending_approvals
                       SET status = ${input.status},
                           decision_json = ${decisionJson},
                           settled_at = ${input.settlement.settledAt}
                     WHERE approval_id = ${input.approvalId}
                       AND session_id = ${input.session.sessionId}
                  `
                  if (input.event !== undefined) {
                    yield* insertEventSql(input.event)
                  }
                  yield* upsertSessionSql(input.session)
                })
              )
              .pipe(
                Effect.flatMap(() => {
                  maybeTightenSidecars()
                  if (input.event !== undefined) {
                    return maybeSchedulePrune(
                      input.session.sessionId,
                      input.event,
                      input.maxEventBufferSize
                    )
                      ? maybeFlushScheduledPrunesEffect
                      : Effect.void
                  }
                  return Effect.void
                }),
                Effect.asVoid,
                Effect.orDie
              ),

      abortPendingApprovals: (sessionId, settledAt) =>
        storeClosed
          ? Effect.void
          : sql`
              UPDATE daemon_pending_approvals
                 SET status = 'aborted',
                     settled_at = ${settledAt}
               WHERE session_id = ${sessionId}
                 AND status = 'pending'
            `.pipe(Effect.asVoid, Effect.ignore),

      getCommandReceipt: (sessionId, clientMessageId) =>
        storeClosed
          ? Effect.succeed(Option.none())
          : sql`
              SELECT * FROM daemon_command_receipts
               WHERE session_id = ${sessionId}
                 AND client_message_id = ${clientMessageId}
               LIMIT 1
            `.pipe(
              Effect.map((rows) => {
                if (rows.length === 0) return Option.none()
                return Option.map(decodeDaemonReceiptRow(rows[0]), toReceiptRecord)
              }),
              Effect.orElseSucceed(() => Option.none())
            ),

      admitPromptTurn: (input) =>
        storeClosed
          ? Effect.succeed({ admitted: true as const })
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  if (input.clientMessageId !== undefined) {
                    const existingRows = yield* sql`
                      SELECT * FROM daemon_command_receipts
                       WHERE session_id = ${input.session.sessionId}
                         AND client_message_id = ${input.clientMessageId}
                       LIMIT 1
                    `
                    if (existingRows.length > 0) {
                      const decoded = decodeDaemonReceiptRow(existingRows[0])
                      if (Option.isSome(decoded)) {
                        return {
                          admitted: false as const,
                          existing: toReceiptRecord(decoded.value)
                        }
                      }
                    }
                    yield* sql`
                      INSERT INTO daemon_command_receipts (
                        session_id,
                        client_message_id,
                        turn_number,
                        start_seq,
                        accepted_at
                      ) VALUES (
                        ${input.session.sessionId},
                        ${input.clientMessageId},
                        ${input.session.turns},
                        ${input.startEvent.seq},
                        ${input.acceptedAt}
                      )
                    `
                  }
                  yield* insertEventSql(input.startEvent)
                  yield* upsertSessionSql(input.session)
                  return { admitted: true as const }
                })
              )
              .pipe(
                Effect.tap((outcome) =>
                  outcome.admitted
                    ? Effect.suspend(() => {
                        maybeTightenSidecars()
                        return maybeSchedulePrune(
                          input.session.sessionId,
                          input.startEvent,
                          input.maxEventBufferSize
                        )
                          ? maybeFlushScheduledPrunesEffect
                          : Effect.void
                      })
                    : Effect.void
                ),
                Effect.orDie
              ),

      recordCommandReceipt: (receipt) =>
        storeClosed
          ? Effect.succeed(receipt)
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* sql`
                    INSERT OR IGNORE INTO daemon_command_receipts (
                      session_id,
                      client_message_id,
                      turn_number,
                      start_seq,
                      accepted_at
                    ) VALUES (
                      ${receipt.sessionId},
                      ${receipt.clientMessageId},
                      ${receipt.turnNumber},
                      ${receipt.startSeq},
                      ${receipt.acceptedAt}
                    )
                  `
                  const rows = yield* sql`
                    SELECT * FROM daemon_command_receipts
                     WHERE session_id = ${receipt.sessionId}
                       AND client_message_id = ${receipt.clientMessageId}
                     LIMIT 1
                  `
                  if (rows.length > 0) {
                    const decoded = decodeDaemonReceiptRow(rows[0])
                    if (Option.isSome(decoded)) {
                      return toReceiptRecord(decoded.value)
                    }
                  }
                  return receipt
                })
              )
              .pipe(Effect.orDie),

      removeSession: (sessionId) =>
        storeClosed
          ? Effect.void
          : sql
              .withTransaction(
                Effect.gen(function* () {
                  pendingPrunes.delete(sessionId)
                  unprunedCounts.delete(sessionId)
                  yield* sql`DELETE FROM daemon_command_receipts WHERE session_id = ${sessionId}`
                  yield* sql`DELETE FROM daemon_pending_approvals WHERE session_id = ${sessionId}`
                  yield* sql`DELETE FROM daemon_session_events WHERE session_id = ${sessionId}`
                  yield* sql`DELETE FROM daemon_sessions WHERE session_id = ${sessionId}`
                })
              )
              .pipe(Effect.asVoid, Effect.orDie),

      flushMaintenance: () => runCoalescedPrunes
    }
  }
)

export interface PendingApprovalSlot {
  readonly snapshot: ApprovalRequestSnapshot
  readonly deferred: Deferred.Deferred<ApprovalSettlementResult>
  settled: boolean
}

export interface HydratedSessionRuntime {
  readonly engineScope: Scope.Closeable
  readonly engineCtx: Context.Context<PsionicEngineServices>
  readonly runner: SessionRunnerShape
  readonly bus: SessionEventBusShape
  readonly taskRuntime: TaskRuntime
  instance: PsionicSessionInstance
}

export interface ManagedEngineSession {
  readonly id: string
  readonly cwd: string
  readonly createdAt: string
  createRequest: CreateSessionRequest
  readonly maxEventBufferSize: number
  readonly userStoppedTaskIds: Set<string>
  readonly hydrationMutex: Semaphore.Semaphore
  readonly promptMutex: Semaphore.Semaphore
  readonly logMutex: Semaphore.Semaphore
  hydrated?: HydratedSessionRuntime | undefined
  title: string
  model: string
  provider: string
  baseUrl: string
  permissionMode: string
  reasoningEffort?: string | undefined
  transcriptPath?: string | undefined
  driverKind: string
  driverMeta?: Readonly<Record<string, unknown>> | undefined
  status: SessionStatus
  updatedAt: string
  turns: number
  respawnCount: number
  totalInputTokens: number
  totalOutputTokens: number
  lastError?: string | undefined
  nextSeq: number
  readonly logBuffer: Array<SessionLogEntry>
  readonly logSubscribers: Set<Queue.Queue<SessionLogEntry, Cause.Done>>
  readonly pendingApprovals: Map<string, PendingApprovalSlot>
  readonly settledApprovals: Map<string, ApprovalSettlementResult>
  readonly commandReceipts: Map<string, DaemonCommandReceiptRecord>
  activeTurnDone?: Deferred.Deferred<void> | undefined
  activeTurnNumber?: number | undefined
  abortingTurnDone?: Deferred.Deferred<void> | undefined
  autoTitleScheduled?: boolean | undefined
}

export function extractClientMessageId(request: PromptSessionRequest): string | undefined {
  if (typeof request.clientMessageId === "string") {
    const trimmed = request.clientMessageId.trim()
    if (trimmed.length > 0) return trimmed
  }
  const metaVal = request.metadata?.["clientMessageId"]
  if (typeof metaVal === "string") {
    const trimmed = metaVal.trim()
    if (trimmed.length > 0) return trimmed
  }
  return undefined
}

export function toSessionTaskSummary(task: TaskState): SessionTaskSummary {
  return {
    id: task.id,
    kind: task.kind,
    status: task.status,
    label: task.label,
    outputFile: task.outputFile,
    startedAt: task.startedAt,
    ...(task.finishedAt !== undefined ? { finishedAt: task.finishedAt } : {}),
    ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
    ...(task.error !== undefined ? { error: task.error } : {}),
    ...(task.pid !== undefined ? { pid: task.pid } : {})
  }
}

export function syncMetadataFromInstance(entry: ManagedEngineSession): void {
  const inst = entry.hydrated?.instance
  if (!inst) return
  const nextTitle = inst.getTitle?.()
  if (
    nextTitle !== undefined &&
    nextTitle.length > 0 &&
    !isPlaceholderSessionTitle(nextTitle)
  ) {
    entry.title = nextTitle
  }
  entry.model = inst.getModel()
  entry.provider = inst.getProvider()
  entry.baseUrl = inst.getBaseUrl()
  entry.permissionMode = inst.getPermissionMode()
  const nextEffort = inst.getReasoningEffort?.()
  if (nextEffort !== undefined) {
    entry.reasoningEffort = nextEffort
  }
  const nextTranscriptPath = inst.getTranscriptPath?.()
  if (nextTranscriptPath !== undefined && nextTranscriptPath.length > 0) {
    entry.transcriptPath = nextTranscriptPath
  }
  const nextKind = inst.getDriverKind?.()
  if (nextKind !== undefined && nextKind.length > 0) {
    entry.driverKind = nextKind
  }
  const nextMeta = inst.getDriverMeta?.()
  if (nextMeta !== undefined) {
    entry.driverMeta = nextMeta
  }
}

export function toPersistedSessionStateRow(
  entry: ManagedEngineSession,
  defaultBufferSize: number
): PersistedDaemonSessionRow {
  syncMetadataFromInstance(entry)
  const req = entry.createRequest
  const hasMeta =
    req.protocol !== undefined ||
    req.contextLimit !== undefined ||
    req.systemPrompt !== undefined ||
    req.headless !== undefined ||
    entry.maxEventBufferSize !== defaultBufferSize ||
    entry.driverMeta !== undefined
  return {
    sessionId: entry.id,
    title: entry.title,
    cwd: entry.cwd,
    model: entry.model,
    provider: entry.provider,
    baseUrl: entry.baseUrl,
    permissionMode: entry.permissionMode,
    ...(entry.reasoningEffort !== undefined ? { reasoningEffort: entry.reasoningEffort } : {}),
    status: entry.status,
    turns: entry.turns,
    respawnCount: entry.respawnCount,
    latestSeq: Math.max(0, entry.nextSeq - 1),
    totalInputTokens: entry.totalInputTokens,
    totalOutputTokens: entry.totalOutputTokens,
    ...(entry.transcriptPath !== undefined ? { transcriptPath: entry.transcriptPath } : {}),
    driverKind: entry.driverKind,
    ...(hasMeta
      ? {
          metaEnvelope: {
            ...(req.protocol !== undefined ? { protocol: req.protocol } : {}),
            ...(req.contextLimit !== undefined ? { contextLimit: req.contextLimit } : {}),
            ...(req.systemPrompt !== undefined ? { systemPrompt: req.systemPrompt } : {}),
            ...(req.headless !== undefined ? { headless: req.headless } : {}),
            maxEventBufferSize: entry.maxEventBufferSize,
            ...(entry.driverMeta !== undefined ? { driverMeta: entry.driverMeta } : {})
          }
        }
      : {}),
    ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}

export function toManagedSessionSummary(entry: ManagedEngineSession): SessionSummaryInfo {
  syncMetadataFromInstance(entry)
  const inst = entry.hydrated?.instance
  const taskRt = entry.hydrated?.taskRuntime
  const contextWindowTokens = inst?.getContextWindowTokens?.()
  const availableModels = inst?.getAvailableModels?.()
  const hasForegroundTask = inst
    ? (inst.getHasForegroundTask?.() ?? taskRt!.hasForegroundTask())
    : false
  const runningBackgroundBashCount = inst
    ? (inst.getRunningBackgroundBashCount?.() ?? taskRt!.getRunningBackgroundBashCount())
    : 0
  const runningTaskCount = inst
    ? (inst.getRunningTaskCount?.() ?? taskRt!.getRunningTaskCount())
    : 0
  const sourceHarnessRaw = entry.driverMeta?.["sourceHarness"]
  const resolvedAgentId =
    (typeof sourceHarnessRaw === "string" && sourceHarnessRaw.trim().length > 0
      ? sourceHarnessRaw.trim()
      : undefined) ??
    (typeof entry.createRequest.agentId === "string" && entry.createRequest.agentId.trim().length > 0
      ? entry.createRequest.agentId.trim()
      : undefined) ??
    (entry.driverKind === "claude"
      ? "claude-code"
      : entry.driverKind === "codex"
        ? "codex"
        : entry.driverKind === "psionic"
          ? "psionic-code"
          : entry.provider)
  return {
    id: entry.id,
    title: entry.title,
    status: entry.status,
    cwd: entry.cwd,
    ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
    model: entry.model,
    provider: entry.provider,
    baseUrl: entry.baseUrl,
    permissionMode: entry.permissionMode,
    ...(entry.reasoningEffort !== undefined ? { reasoningEffort: entry.reasoningEffort } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    turns: entry.turns,
    respawnCount: entry.respawnCount,
    latestSeq: entry.nextSeq - 1,
    oldestBufferedSeq: entry.logBuffer[0]?.seq ?? 0,
    bufferedEventCount: entry.logBuffer.length,
    subscriberCount: entry.logSubscribers.size,
    totalInputTokens: entry.totalInputTokens,
    totalOutputTokens: entry.totalOutputTokens,
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    ...(availableModels !== undefined ? { availableModels: [...availableModels] } : {}),
    pendingApprovals: [...entry.pendingApprovals.values()].map((p) => p.snapshot),
    hasForegroundTask,
    runningBackgroundBashCount,
    runningTaskCount,
    ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {})
  }
}

export function buildLogEntryInMemory(
  entry: ManagedEngineSession,
  type: SessionLogEventTypeValue,
  extra: Omit<SessionLogEntry, "seq" | "sessionID" | "timestamp" | "type"> = {},
  nowMs = Date.now()
): SessionLogEntry {
  const seq = entry.nextSeq
  entry.nextSeq += 1
  const timestamp = new Date(nowMs).toISOString()
  entry.updatedAt = timestamp
  return {
    seq,
    sessionID: entry.id,
    timestamp,
    type,
    ...extra
  }
}

export const rehydrateBootSessionsEffect = Effect.fnUntraced(function* (input: {
  readonly store: SessionHostStoreShape
  readonly sessions: Map<string, ManagedEngineSession>
  readonly defaultBufferSize: number
  readonly startedAtMs: number
  readonly startedAtIso: string
}) {
  const bootSessions = yield* input.store.loadBootSessions(input.defaultBufferSize)
  for (const bootItem of bootSessions) {
    const row = bootItem.row
    const createRequest = buildCreateRequestFromPersistedRow(row)
    const settledMap = new Map<string, ApprovalSettlementResult>()
    let hasOrphanedPendingApproval = false
    for (const apr of bootItem.approvals) {
      if (apr.status === "pending") {
        hasOrphanedPendingApproval = true
        settledMap.set(apr.snapshot.approvalID, {
          approvalID: apr.snapshot.approvalID,
          decision: "deny",
          source: "daemon-restart",
          settledAt: input.startedAtIso
        })
      } else if (apr.settlement) {
        settledMap.set(apr.snapshot.approvalID, apr.settlement)
      } else {
        settledMap.set(apr.snapshot.approvalID, {
          approvalID: apr.snapshot.approvalID,
          decision: "deny",
          source: apr.status === "aborted" ? "abort" : "psionic-client",
          settledAt: apr.settledAt ?? row.updatedAt
        })
      }
    }

    const receiptMap = new Map<string, DaemonCommandReceiptRecord>()
    for (const rec of bootItem.receipts) {
      receiptMap.set(rec.clientMessageId, rec)
    }

    const logBuffer = [...bootItem.bufferedEvents]
    const lastBufferedSeq = logBuffer.length > 0 ? logBuffer[logBuffer.length - 1]!.seq : 0
    const nextSeq = Math.max(row.latestSeq, lastBufferedSeq) + 1
    const wasActive = row.status === "running" || row.status === "waiting_approval"

    const rehydratedEntry: ManagedEngineSession = {
      id: row.sessionId,
      cwd: row.cwd,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createRequest,
      maxEventBufferSize: Math.max(
        16,
        row.metaEnvelope?.maxEventBufferSize ?? input.defaultBufferSize
      ),
      userStoppedTaskIds: new Set(),
      hydrationMutex: Semaphore.makeUnsafe(1),
      promptMutex: Semaphore.makeUnsafe(1),
      logMutex: Semaphore.makeUnsafe(1),
      hydrated: undefined,
      title: row.title,
      model: row.model,
      provider: row.provider,
      baseUrl: row.baseUrl,
      permissionMode: row.permissionMode,
      ...(row.reasoningEffort !== undefined ? { reasoningEffort: row.reasoningEffort } : {}),
      ...(row.transcriptPath !== undefined ? { transcriptPath: row.transcriptPath } : {}),
      driverKind: row.driverKind || "psionic",
      ...(row.metaEnvelope?.driverMeta !== undefined
        ? { driverMeta: row.metaEnvelope.driverMeta }
        : {}),
      status: wasActive ? "idle" : row.status,
      turns: row.turns,
      respawnCount: row.respawnCount,
      totalInputTokens: row.totalInputTokens,
      totalOutputTokens: row.totalOutputTokens,
      ...(row.lastError !== undefined ? { lastError: row.lastError } : {}),
      nextSeq,
      logBuffer,
      logSubscribers: new Set(),
      pendingApprovals: new Map(),
      settledApprovals: settledMap,
      commandReceipts: receiptMap
    }

    if (wasActive || hasOrphanedPendingApproval) {
      rehydratedEntry.status = "idle"
      const abortedItem = buildLogEntryInMemory(
        rehydratedEntry,
        "turn_aborted",
        {
          ...(rehydratedEntry.turns > 0 ? { turnNumber: rehydratedEntry.turns } : {}),
          error: "Turn aborted due to unclean daemon restart"
        },
        input.startedAtMs
      )
      rehydratedEntry.logBuffer.push(abortedItem)
      if (rehydratedEntry.logBuffer.length > rehydratedEntry.maxEventBufferSize) {
        rehydratedEntry.logBuffer.splice(
          0,
          rehydratedEntry.logBuffer.length - rehydratedEntry.maxEventBufferSize
        )
      }
      yield* input.store.recoverOrphanedSessionOnBoot({
        session: toPersistedSessionStateRow(rehydratedEntry, input.defaultBufferSize),
        abortedEvent: abortedItem,
        settledAt: input.startedAtIso
      })
    }

    input.sessions.set(rehydratedEntry.id, rehydratedEntry)
  }
})
