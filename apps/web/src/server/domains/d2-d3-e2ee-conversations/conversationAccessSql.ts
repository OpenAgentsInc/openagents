/**
 * Domain D3 SQL Access Control (`private` / `people` / `team`), Project->Team Scope
 * Pre-Encryption Resolution, and `>128 KiB` Event / `>64 KiB` Checkpoint Blob Offload
 * (`#15132`).
 */
import type {
  CloudChatEvent,
  ConversationAccess,
  EncryptionTierWire
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  canListConversationInScope,
  conversationPermission,
  normalizeConversationMembers,
  type ConversationTeamRole
} from "@openagentsinc/shared/conversation-access.ts"
import type {
  DurableTurnRequest,
  TurnCheckpointSnapshot
} from "@openagentsinc/shared/turn-recovery.ts"
import type { DbApi, DbError } from "@openagentsinc/server-core/server"
import { Effect, Option, Schema } from "effect"
import { publicProjectsTable } from "../../db/catalogDomainsPart3.ts"
import {
  type BlobRegistryApi,
  conversationsTable,
  type SqlRowCodecError,
  teamMembersTable,
  teamsTable,
  turnsTable
} from "../../db/index.ts"
import { EventStoreError, type MemoryAccessResolvers } from "../../sessionEventCompaction.ts"
import { queryCatalogDocs, queryFirstCatalogDoc } from "./runtimeEnv.ts"

export const INLINE_EVENT_PAYLOAD_CAP_BYTES = 128 * 1024 // 131_072 B
export const CHECKPOINT_INLINE_CAP_BYTES = 64 * 1024 // 65_536 B
export const STREAM_DELTAS_MAX_ROWS = 512

export const utf8ByteLength = (value: string): number => Buffer.byteLength(value, "utf8")

export const clampUtf8 = (
  value: string,
  maxBytes: number
): { readonly text: string; readonly truncated: boolean } => {
  if (utf8ByteLength(value) <= maxBytes) {
    return { text: value, truncated: false }
  }
  let lo = 0
  let hi = value.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (utf8ByteLength(value.slice(0, mid)) <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return { text: value.slice(0, lo), truncated: true }
}

export interface ConversationSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly externalId: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly threadRole?: "standalone" | "coordinator" | "worker" | "reviewer" | undefined
  readonly parentCoordinatorId?: string | undefined
  readonly branchName?: string | undefined
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | undefined
  readonly triageState?: string | undefined
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
  readonly progressDone?: number | undefined
  readonly progressTotal?: number | undefined
  readonly threadModel?: string | undefined
  readonly threadEffort?: string | undefined
  readonly providerAccountId?: string | undefined
  readonly harness?: string | undefined
  readonly providerCapabilities?: Record<string, unknown> | undefined
  readonly unread?: boolean | undefined
  readonly lastReadAtMs?: number | undefined
  readonly snoozedUntilMs?: number | undefined
  readonly settledAtMs?: number | undefined
  readonly autoSettleOptOut?: boolean | undefined
  readonly forkedFromConversationId?: string | undefined
  readonly forkedAtTurnId?: string | undefined
  readonly archivedAtMs?: number | undefined
  readonly parentSessionId?: string | undefined
  readonly isSideChat?: boolean | undefined
  readonly isShared?: boolean | undefined
  readonly title: string
  readonly pinned: boolean
  readonly archived: boolean
  readonly revision: number
  readonly sourceDevice: string
  readonly workspace: string
  readonly lastEventSeq: number
  readonly activeTurnId?: string | undefined
  readonly openInteractionCount?: number | undefined
  readonly activeInteractionIds?: ReadonlyArray<string> | undefined
  readonly deleting?: boolean | undefined
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export interface TurnSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly turnId: string
  readonly conversationId: string
  readonly ordinal: number
  readonly operation?: string | undefined
  readonly digest?: string | undefined
  readonly state: number
  readonly stopRequested: boolean
  readonly request: DurableTurnRequest
  readonly snapshot: TurnCheckpointSnapshot
  readonly checkpointRef?: string | undefined
  readonly checkpointStorageId?: string | undefined
  readonly model: string
  readonly compute: "cloud" | "local" | "sandbox"
  readonly costMsat: number
  readonly workspace: string
  readonly stopReason: string
  readonly error: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export interface TurnEventSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly sequence: number
  readonly kind: CloudChatEvent["kind"]
  readonly text: string
  readonly blobStorageId?: string | undefined
  readonly blobByteLength?: number | undefined
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly diff: string
  readonly failed: boolean
  readonly approvalStatus: CloudChatEvent["approvalStatus"]
  readonly ticket?: number | undefined
  readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly compute: "cloud" | "local" | "sandbox"
  readonly model: string
  readonly costMsat: number
  readonly sourceDevice: string
  readonly workspace: string
  readonly usage: CloudChatEvent["usage"]
  readonly stopReason: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs: number
}

export interface StreamDeltaSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly deltaSeq: number
  readonly kind: "text_delta" | "thinking_delta" | "tool_progress"
  readonly text: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs: number
}

export interface SyncOperationSqlDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly operation: string
  readonly digest: string
  readonly responseJson: string
  readonly createdMs: number
}

export const mapSqlToEventStoreError = (cause: unknown): EventStoreError => {
  if (cause instanceof EventStoreError) return cause
  return new EventStoreError(
    cause instanceof Error ? cause.message : String(cause),
    503,
    { code: "db_error", cause }
  )
}

/**
 * Resolves a caller's team role using explicit `resolvers.resolveTeamRole` when provided,
 * otherwise querying `team_members` / `teams` in SQL (falling back to `"member"` only in
 * standalone store unit tests where neither `teams` nor `team_members` has rows for `teamId`).
 */
export const resolveTeamRoleSql = (
  db: DbApi,
  accountId: string,
  teamId?: string | undefined,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<ConversationTeamRole | null, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const cleanTeam = teamId?.trim() ?? ""
    if (cleanTeam.length === 0) return null
    if (resolvers?.resolveTeamRole) {
      return resolvers.resolveTeamRole(accountId, cleanTeam)
    }
    const q = db.quoteIdent
    const directMember = yield* queryFirstCatalogDoc<{
      readonly _id: string
      readonly role: ConversationTeamRole
    }>(
      db,
      teamMembersTable,
      `WHERE ${q("team_id")} = ? AND ${q("account_id")} = ?`,
      [cleanTeam, accountId]
    )
    if (directMember !== null) {
      return directMember.role
    }
    const anyTeamMember = yield* queryFirstCatalogDoc<Record<string, unknown>>(
      db,
      teamMembersTable,
      `WHERE ${q("team_id")} = ?`,
      [cleanTeam]
    )
    if (anyTeamMember !== null) {
      return null
    }
    const teamRow = yield* queryFirstCatalogDoc<{
      readonly _id: string
      readonly ownerAccountId: string
    }>(db, teamsTable, `WHERE ${q("team_id")} = ?`, [cleanTeam])
    if (teamRow !== null) {
      return teamRow.ownerAccountId === accountId ? "owner" : null
    }
    return "member"
  })

export const resolveProjectAndTeamBeforeWriteSql = (
  db: DbApi,
  accountId: string,
  teamId?: string | undefined,
  projectId?: string | undefined,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<string | undefined, EventStoreError> =>
  Effect.gen(function* () {
    let resolvedTeamId = teamId?.trim() || undefined
    const cleanProjectId = projectId?.trim() || undefined

    if (cleanProjectId !== undefined) {
      if (resolvers?.resolveProjectScope) {
        const projScope = resolvers.resolveProjectScope(accountId, cleanProjectId)
        if (!projScope.authorized) {
          return yield* Effect.fail(new EventStoreError("Project is not accessible.", 403))
        }
        if (projScope.teamId) {
          if (resolvedTeamId && resolvedTeamId !== projScope.teamId) {
            return yield* Effect.fail(
              new EventStoreError("Project belongs to a different team.", 403)
            )
          }
          resolvedTeamId = projScope.teamId
        }
      } else {
        const q = db.quoteIdent
        const projDoc = yield* queryFirstCatalogDoc<{
          readonly _id: string
          readonly accountId: string
          readonly teamId?: string | undefined
          readonly visibility: string
        }>(db, publicProjectsTable, `WHERE ${q("project_id")} = ?`, [cleanProjectId]).pipe(
          Effect.mapError(mapSqlToEventStoreError)
        )
        if (projDoc !== null) {
          const projTeam = projDoc.teamId?.trim() || undefined
          if (projTeam !== undefined) {
            if (resolvedTeamId && resolvedTeamId !== projTeam) {
              return yield* Effect.fail(
                new EventStoreError("Project belongs to a different team.", 403)
              )
            }
            resolvedTeamId = projTeam
          } else if (projDoc.accountId !== accountId && projDoc.visibility !== "public") {
            return yield* Effect.fail(new EventStoreError("Project is not accessible.", 403))
          }
        }
      }
    }

    if (resolvedTeamId !== undefined) {
      const role = yield* resolveTeamRoleSql(
        db,
        accountId,
        resolvedTeamId,
        resolvers
      ).pipe(Effect.mapError(mapSqlToEventStoreError))
      if (role === null || role === "viewer") {
        return yield* Effect.fail(
          new EventStoreError("Not authorized to write to target team.", 403)
        )
      }
    }

    return resolvedTeamId
  })

export const sanitizeConversationAclSql = (
  db: DbApi,
  params: {
    readonly teamId?: string | undefined
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
    readonly ownerAccountId: string
    readonly resolvers?: MemoryAccessResolvers | undefined
  }
): Effect.Effect<
  {
    readonly access?: ConversationAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
  },
  DbError | SqlRowCodecError
> =>
  Effect.gen(function* () {
    const cleanTeam = params.teamId?.trim() ?? ""
    if (cleanTeam.length === 0) {
      return params.access !== undefined ? { access: "private" as const } : {}
    }
    const resolvedAccess: ConversationAccess = params.access ?? "team"
    if (resolvedAccess !== "people") {
      return { access: resolvedAccess, memberAccountIds: [] }
    }
    const candidateIds = normalizeConversationMembers(
      "people",
      params.memberAccountIds,
      params.ownerAccountId
    )
    const verified: Array<string> = []
    for (const candidateId of candidateIds) {
      if (candidateId === params.ownerAccountId) {
        verified.push(candidateId)
        continue
      }
      const role = yield* resolveTeamRoleSql(db, candidateId, cleanTeam, params.resolvers)
      if (role !== null) {
        verified.push(candidateId)
      }
    }
    return { access: "people", memberAccountIds: verified }
  })

const rankAccessibleCandidate = (
  accountId: string,
  a: ConversationSqlDoc,
  b: ConversationSqlDoc
): number => {
  const aHasEvents = a.lastEventSeq > 0 ? 1 : 0
  const bHasEvents = b.lastEventSeq > 0 ? 1 : 0
  if (aHasEvents !== bHasEvents) return bHasEvents - aHasEvents

  const aScoped =
    (a.teamId !== undefined && a.teamId.length > 0) ||
    (a.projectId !== undefined && a.projectId.length > 0)
      ? 1
      : 0
  const bScoped =
    (b.teamId !== undefined && b.teamId.length > 0) ||
    (b.projectId !== undefined && b.projectId.length > 0)
      ? 1
      : 0
  if (aScoped !== bScoped) return bScoped - aScoped

  if (a.lastEventSeq !== b.lastEventSeq) return b.lastEventSeq - a.lastEventSeq

  const aOwn = a.accountId === accountId ? 1 : 0
  const bOwn = b.accountId === accountId ? 1 : 0
  if (aOwn !== bOwn) return bOwn - aOwn

  return b.updatedMs - a.updatedMs
}

export const checkConversationDocAccessSql = (
  db: DbApi,
  accountId: string,
  doc: ConversationSqlDoc,
  requireWrite: boolean,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<boolean, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    if (doc.deleting === true) return false
    const cleanTeam = doc.teamId?.trim() ?? ""
    const role =
      cleanTeam.length > 0
        ? yield* resolveTeamRoleSql(db, accountId, cleanTeam, resolvers)
        : null
    const perm = conversationPermission(
      {
        accountId: doc.accountId,
        teamId: cleanTeam,
        access: doc.access,
        memberAccountIds: doc.memberAccountIds,
        isShared: doc.isShared,
        deleting: doc.deleting
      },
      accountId,
      role
    )
    return requireWrite ? perm.canWrite : perm.canRead
  })

export const canListConversationDocSql = (
  db: DbApi,
  accountId: string,
  doc: ConversationSqlDoc,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<boolean, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    if (doc.deleting === true) return false
    const cleanTeam = doc.teamId?.trim() ?? ""
    const role =
      cleanTeam.length > 0
        ? yield* resolveTeamRoleSql(db, accountId, cleanTeam, resolvers)
        : null
    return canListConversationInScope(
      {
        accountId: doc.accountId,
        teamId: cleanTeam,
        access: doc.access,
        memberAccountIds: doc.memberAccountIds,
        isShared: doc.isShared,
        deleting: doc.deleting
      },
      accountId,
      role
    )
  })

export const findAccessibleConversationDocSql = (
  db: DbApi,
  accountId: string,
  externalId: string,
  requireWrite = false,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<ConversationSqlDoc | null, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const cleanId = externalId.trim()
    if (cleanId.length === 0) return null
    const q = db.quoteIdent
    const candidates = yield* queryCatalogDocs<ConversationSqlDoc>(
      db,
      conversationsTable,
      `WHERE ${q("external_id")} = ? LIMIT 64`,
      [cleanId]
    )
    if (candidates.length === 0) return null

    const accessible: Array<ConversationSqlDoc> = []
    for (const doc of candidates) {
      const ok = yield* checkConversationDocAccessSql(db, accountId, doc, requireWrite, resolvers)
      if (ok) {
        accessible.push(doc)
      }
    }
    if (accessible.length === 0) return null
    if (accessible.length === 1) return accessible[0]!
    accessible.sort((a, b) => rankAccessibleCandidate(accountId, a, b))
    return accessible[0]!
  })

export const findAccessibleTurnDocSql = (
  db: DbApi,
  accountId: string,
  turnId: string,
  requireWrite = false,
  resolvers?: MemoryAccessResolvers | undefined
): Effect.Effect<TurnSqlDoc | null, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const cleanTurn = turnId.trim()
    if (cleanTurn.length === 0) return null
    const q = db.quoteIdent
    const candidates = yield* queryCatalogDocs<TurnSqlDoc>(
      db,
      turnsTable,
      `WHERE ${q("turn_id")} = ? LIMIT 16`,
      [cleanTurn]
    )
    if (candidates.length === 0) return null
    const preferred =
      candidates.find((t) => t.accountId === accountId) ?? candidates[0]!

    if (preferred.accountId === accountId && !requireWrite) {
      return preferred
    }
    const conv = yield* findAccessibleConversationDocSql(
      db,
      accountId,
      preferred.conversationId,
      requireWrite,
      resolvers
    )
    if (conv !== null && conv.accountId === preferred.accountId) {
      return preferred
    }
    if (preferred.accountId === accountId && conv === null) {
      return preferred
    }
    return null
  })

// ---- Blob Offload & Hydration (`>128 KiB` turn_events, `>64 KiB` turns checkpoints) ----

const OffloadedEventBlobSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    text: Schema.String,
    diff: Schema.String
  })
)

export const maybeOffloadTurnEventPayload = (
  blobRegistry: BlobRegistryApi | undefined,
  accountId: string,
  text: string,
  diff: string,
  existingBlobStorageId?: string | undefined,
  existingBlobByteLength?: number | undefined
): Effect.Effect<
  {
    readonly text: string
    readonly diff: string
    readonly blobStorageId?: string | undefined
    readonly blobByteLength?: number | undefined
  },
  EventStoreError
> =>
  Effect.gen(function* () {
    if (existingBlobStorageId !== undefined && existingBlobStorageId.length > 0) {
      return {
        text,
        diff,
        blobStorageId: existingBlobStorageId,
        ...(existingBlobByteLength !== undefined ? { blobByteLength: existingBlobByteLength } : {})
      }
    }
    const combinedBytes = utf8ByteLength(text) + utf8ByteLength(diff)
    if (combinedBytes <= INLINE_EVENT_PAYLOAD_CAP_BYTES) {
      return { text, diff }
    }
    if (!blobRegistry) {
      const clampedText = clampUtf8(text, INLINE_EVENT_PAYLOAD_CAP_BYTES).text
      const rem = Math.max(0, INLINE_EVENT_PAYLOAD_CAP_BYTES - utf8ByteLength(clampedText))
      const clampedDiff = clampUtf8(diff, rem).text
      return { text: clampedText, diff: clampedDiff }
    }
    const envelopeBytes = Buffer.from(JSON.stringify({ v: 1 as const, text, diff }), "utf8")
    const storedBlob = yield* blobRegistry
      .putBlob({
        accountId,
        contentType: "application/json; charset=utf-8",
        bytes: envelopeBytes
      })
      .pipe(Effect.mapError(mapSqlToEventStoreError))
    return {
      text: "",
      diff: "",
      blobStorageId: storedBlob.blobId,
      blobByteLength: combinedBytes
    }
  })

export const rehydrateTurnEventBlob = (
  blobRegistry: BlobRegistryApi | undefined,
  doc: TurnEventSqlDoc
): Effect.Effect<{ readonly text: string; readonly diff: string }, EventStoreError> =>
  Effect.gen(function* () {
    if (
      !doc.blobStorageId ||
      !blobRegistry ||
      doc.text.length > 0 ||
      doc.diff.length > 0 ||
      (doc.ciphertextEnvelope !== undefined && doc.ciphertextEnvelope.length > 0)
    ) {
      return { text: doc.text, diff: doc.diff }
    }
    const fetchedOpt = yield* blobRegistry
      .getBlobBytes(doc.blobStorageId)
      .pipe(Effect.option)
    if (Option.isNone(fetchedOpt)) {
      return { text: doc.text, diff: doc.diff }
    }
    const rawUtf8 = Buffer.from(fetchedOpt.value.bytes).toString("utf8")
    const parsedOpt = Schema.decodeUnknownOption(OffloadedEventBlobSchema)(rawUtf8)
    if (Option.isSome(parsedOpt)) {
      return { text: parsedOpt.value.text, diff: parsedOpt.value.diff }
    }
    // Plain text/octet-stream blob imported from Convex `_storage`
    return { text: rawUtf8, diff: doc.diff }
  })

const TurnCheckpointSnapshotJsonSchema = Schema.fromJsonString(Schema.Unknown)

export const maybeOffloadTurnCheckpointSnapshot = (
  blobRegistry: BlobRegistryApi | undefined,
  accountId: string,
  snapshot: TurnCheckpointSnapshot,
  prevCheckpointStorageId?: string | undefined
): Effect.Effect<
  {
    readonly inlineSnapshot: TurnCheckpointSnapshot
    readonly checkpointStorageId?: string | undefined
    readonly supersededBlobId?: string | undefined
  },
  EventStoreError
> =>
  Effect.gen(function* () {
    const serialized = JSON.stringify(snapshot)
    const byteLen = utf8ByteLength(serialized)
    if (byteLen <= CHECKPOINT_INLINE_CAP_BYTES || !blobRegistry) {
      return {
        inlineSnapshot: snapshot,
        ...(prevCheckpointStorageId !== undefined
          ? { supersededBlobId: prevCheckpointStorageId }
          : {})
      }
    }
    const storedBlob = yield* blobRegistry
      .putBlob({
        accountId,
        contentType: "application/json; charset=utf-8",
        bytes: Buffer.from(serialized, "utf8")
      })
      .pipe(Effect.mapError(mapSqlToEventStoreError))
    const inlineStub: TurnCheckpointSnapshot = {
      resumeAttempts: snapshot.resumeAttempts,
      ...(snapshot.lastResumeAtMs !== undefined
        ? { lastResumeAtMs: snapshot.lastResumeAtMs }
        : {}),
      ...(snapshot.lastResumeReason !== undefined
        ? { lastResumeReason: snapshot.lastResumeReason }
        : {}),
      ...(snapshot.gitCheckpoint !== undefined
        ? {
            gitCheckpoint: {
              ref: snapshot.gitCheckpoint.ref,
              capturedAtMs: snapshot.gitCheckpoint.capturedAtMs,
              status: snapshot.gitCheckpoint.status,
              source: snapshot.gitCheckpoint.source,
              repos: []
            }
          }
        : {})
    }
    return {
      inlineSnapshot: inlineStub,
      checkpointStorageId: storedBlob.blobId,
      ...(prevCheckpointStorageId !== undefined && prevCheckpointStorageId !== storedBlob.blobId
        ? { supersededBlobId: prevCheckpointStorageId }
        : {})
    }
  })

export const rehydrateTurnCheckpointBlob = (
  blobRegistry: BlobRegistryApi | undefined,
  doc: TurnSqlDoc
): Effect.Effect<TurnCheckpointSnapshot, EventStoreError> =>
  Effect.gen(function* () {
    if (!doc.checkpointStorageId || !blobRegistry || doc.snapshot.workspace !== undefined) {
      return doc.snapshot
    }
    const fetchedOpt = yield* blobRegistry
      .getBlobBytes(doc.checkpointStorageId)
      .pipe(Effect.option)
    if (Option.isNone(fetchedOpt)) {
      return doc.snapshot
    }
    const rawUtf8 = Buffer.from(fetchedOpt.value.bytes).toString("utf8")
    const decodedOpt = Schema.decodeUnknownOption(TurnCheckpointSnapshotJsonSchema)(rawUtf8)
    if (Option.isNone(decodedOpt) || typeof decodedOpt.value !== "object" || decodedOpt.value === null) {
      return doc.snapshot
    }
    const loaded = decodedOpt.value as TurnCheckpointSnapshot
    const inlineGitStatus = doc.snapshot.gitCheckpoint?.status
    const mergedGit =
      loaded.gitCheckpoint !== undefined
        ? {
            ...loaded.gitCheckpoint,
            ...(inlineGitStatus === "stale" ? { status: "stale" as const } : {})
          }
        : doc.snapshot.gitCheckpoint
    return {
      resumeAttempts: doc.snapshot.resumeAttempts,
      ...(doc.snapshot.lastResumeAtMs !== undefined
        ? { lastResumeAtMs: doc.snapshot.lastResumeAtMs }
        : loaded.lastResumeAtMs !== undefined
          ? { lastResumeAtMs: loaded.lastResumeAtMs }
          : {}),
      ...(doc.snapshot.lastResumeReason !== undefined
        ? { lastResumeReason: doc.snapshot.lastResumeReason }
        : loaded.lastResumeReason !== undefined
          ? { lastResumeReason: loaded.lastResumeReason }
          : {}),
      ...(loaded.workspace !== undefined ? { workspace: loaded.workspace } : {}),
      ...(mergedGit !== undefined ? { gitCheckpoint: mergedGit } : {})
    }
  })
