/**
 * Effuse Sync HTTP RPC Dispatcher (`conversations:*`, `turns:*`, `events:*`,
 * `snapshots:*`, `sync:*`, `e2eeDevices:*`, plus delegation to D1/D4/D7 in Part 2 — `#15135`).
 */
import { createHmac, timingSafeEqual } from "node:crypto"
import type { CloudEventKind, CloudSyncEventInput, CloudSyncRequest } from "@openagentsinc/shared/cloud-wire.ts"
import type { TurnGitCheckpoint, WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"
import { Clock, Effect, Option } from "effect"
import {
  mintPrefixedId, turnEventsTable, turnsTable
} from "../db/index.ts"
import {
  appendStreamDeltaSql, buildEffuseSessionEventStoreApi, clearStreamDeltasForTurnSql,
  E2eeDeviceRepoError, findAccessibleConversationDocSql, findAccessibleTurnDocSql,
  getSessionSnapshotWireSql, listStreamDeltasSql, makeE2eeDevicesRepository,
  publishConversationStreamDelta, queryCatalogDocs, type TurnEventSqlDoc
} from "../domains/d2-d3-e2ee-conversations/index.ts"
import type { BootedEffuseWebSyncState, SyncAuthenticatedActor } from "../effuseRealtimeRuntime.ts"
import type { EncryptionKeyServiceApi } from "../crypto/EncryptionKeyService.ts"
import { EventStoreError } from "../sessionEventCompaction.ts"
import {
  dispatchDomainAccountTeamAndFleetRpc, enrichConversationWire, enrichEventWire,
  enrichTurnWire, SyncRpcHttpError
} from "./effuseSyncRpcDispatchPart2.ts"

export { SyncRpcHttpError }

const BLOB_URL_TTL_MS = 15 * 60 * 1_000
const BLOB_HMAC_SECRET = "oa-effuse-sync-blob-ticket-v1"

export const signSyncBlobTicket = (
  mode: "upload" | "download",
  blobId: string,
  accountId: string,
  expiresMs: number,
  secret = BLOB_HMAC_SECRET
): string =>
  createHmac("sha256", secret)
    .update(`${mode}:${blobId}:${accountId}:${expiresMs}`, "utf8")
    .digest("base64url")

export const verifySyncBlobTicket = (input: {
  readonly mode: "upload" | "download"
  readonly blobId: string
  readonly accountId: string
  readonly expiresMs: number
  readonly sig: string
  readonly nowMs: number
  readonly secret?: string | undefined
}): boolean => {
  if (!input.sig || !Number.isFinite(input.expiresMs) || input.expiresMs <= input.nowMs) return false
  const expected = signSyncBlobTicket(
    input.mode,
    input.blobId,
    input.accountId,
    input.expiresMs,
    input.secret ?? BLOB_HMAC_SECRET
  )
  const a = Buffer.from(input.sig, "utf8")
  const b = Buffer.from(expected, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

export const buildPresignedBlobUploadDescriptor = (input: {
  readonly origin: string
  readonly accountId: string
  readonly nowMs: number
  readonly secret?: string | undefined
}) => {
  const blobId = mintPrefixedId("blob", input.nowMs)
  const expiresMs = input.nowMs + BLOB_URL_TTL_MS
  const sig = signSyncBlobTicket("upload", blobId, input.accountId, expiresMs, input.secret)
  const qs = new URLSearchParams({ acct: input.accountId, expires: String(expiresMs), sig })
  const url = `${input.origin.replace(/\/+$/, "")}/api/sync/blobs/upload/${encodeURIComponent(blobId)}?${qs.toString()}`
  return { url, uploadUrl: url, method: "PUT" as const, blobId, storageId: blobId, expiresAtMs: expiresMs }
}

export const buildPresignedBlobDownloadUrl = (input: {
  readonly origin: string
  readonly blobId: string
  readonly accountId: string
  readonly nowMs: number
  readonly secret?: string | undefined
}): string => {
  const expiresMs = input.nowMs + BLOB_URL_TTL_MS
  const sig = signSyncBlobTicket("download", input.blobId, input.accountId, expiresMs, input.secret)
  const qs = new URLSearchParams({ acct: input.accountId, expires: String(expiresMs), sig })
  return `${input.origin.replace(/\/+$/, "")}/api/sync/blobs/${encodeURIComponent(input.blobId)}?${qs.toString()}`
}

const mapStoreErr = (err: unknown): SyncRpcHttpError => {
  if (err instanceof SyncRpcHttpError) return err
  if (err instanceof EventStoreError) {
    const staleMatch = /minWriteEpoch=(\d+),\s*currentEpoch=(\d+)/.exec(err.message)
    return new SyncRpcHttpError({
      status: err.status,
      message: err.message,
      errorData: {
        _tag: err.code === "EPOCH_STALE" ? "EpochStaleError" : err.code === "DEVICE_REVOKED" ? "DeviceRevokedError" : "EventStoreError",
        ...(err.code ? { code: err.code } : {}),
        ...(staleMatch ? { minWriteEpoch: Number(staleMatch[1]), currentEpoch: Number(staleMatch[2]) } : {}),
        reason: err.message
      }
    })
  }
  if (err instanceof E2eeDeviceRepoError) {
    return new SyncRpcHttpError({
      status: err.status,
      message: err.reason,
      errorData: { _tag: err.code === "DEVICE_REVOKED" ? "DeviceRevokedError" : "E2eeDeviceRepoError", code: err.code, reason: err.reason }
    })
  }
  return new SyncRpcHttpError({ status: 500, message: err instanceof Error ? err.message : String(err) })
}

export const dispatchEffuseSyncRpc = (input: {
  readonly kind: "query" | "mutate"
  readonly path: string
  readonly args: Record<string, unknown>
  readonly actor: SyncAuthenticatedActor
  readonly booted: BootedEffuseWebSyncState
  readonly encryption?: EncryptionKeyServiceApi | undefined
  readonly requestOrigin: string
  readonly blobSigningSecret?: string | undefined
}): Effect.Effect<unknown, SyncRpcHttpError> =>
  Effect.gen(function* () {
    const { kind, path, args, actor, booted, encryption, requestOrigin, blobSigningSecret } = input
    const { db, blobRegistry, broadcastHub, liveQueryInvalidator } = booted
    const q = db.quoteIdent
    const nowMs = Math.round(yield* Clock.currentTimeMillis)
    const str = (k: string, fb = "") => (typeof args[k] === "string" ? String(args[k]).trim() : fb)
    const num = (k: string): number | undefined => (typeof args[k] === "number" && Number.isFinite(args[k]) ? Number(args[k]) : undefined)
    const resolveAcct = (k = "accountId"): Effect.Effect<string, SyncRpcHttpError> => {
      const req = str(k)
      if (!req || req === actor.accountId || actor.isInternalAdmin) return Effect.succeed(req || actor.accountId)
      return Effect.fail(new SyncRpcHttpError({ status: 403, message: "Forbidden: cross-account access denied." }))
    }

    const store = buildEffuseSessionEventStoreApi({
      db,
      blobRegistry,
      liveQueryInvalidator,
      broadcastHub,
      ...(encryption ? { encryptionService: encryption } : {})
    })
    const encOpts = encryption ? { encryptionService: encryption } : undefined

    if (path === "events:generateUploadUrl") {
      const acct = yield* resolveAcct()
      return buildPresignedBlobUploadDescriptor({ origin: requestOrigin, accountId: acct, nowMs, secret: blobSigningSecret })
    }
    if (path === "events:getBlobUrl") {
      const storageId = str("storageId") || str("blobId")
      if (!storageId) return null
      const metaOpt = yield* blobRegistry.getBlobMetadata(storageId).pipe(Effect.mapError(mapStoreErr))
      if (Option.isNone(metaOpt)) return null
      const meta = metaOpt.value
      if (meta.expiresAtMs !== null && meta.expiresAtMs <= nowMs) return null
      if (meta.accountId && meta.accountId !== actor.accountId && !actor.isInternalAdmin) {
        return yield* new SyncRpcHttpError({ status: 403, message: "Forbidden blob access." })
      }
      return buildPresignedBlobDownloadUrl({
        origin: requestOrigin, blobId: meta.blobId, accountId: meta.accountId ?? actor.accountId, nowMs, secret: blobSigningSecret
      })
    }

    if (path.startsWith("conversations:")) {
      const acct = yield* resolveAcct()
      if (path === "conversations:list") {
        const includeArch = args["includeArchived"] === true || args["archived"] === true
        const list = yield* store.listConversations(acct, {
          includeArchived: includeArch, limit: num("limit"), teamId: str("teamId") || undefined, projectId: str("projectId") || undefined
        }).pipe(Effect.mapError(mapStoreErr))
        const filtered = args["archived"] === true ? list.filter((c) => c.archived) : args["archived"] === false ? list.filter((c) => !c.archived) : list
        return filtered.map((c) => enrichConversationWire(c as unknown as Record<string, unknown>))
      }
      const cid = str("externalId") || str("conversationId") || str("id")
      if (!cid) return yield* new SyncRpcHttpError({ status: 400, message: "externalId or conversationId is required." })
      if (path === "conversations:get") {
        const found = yield* store.getConversation(acct, cid).pipe(Effect.mapError(mapStoreErr))
        return found ? enrichConversationWire(found as unknown as Record<string, unknown>) : null
      }
      if (path === "conversations:ensure") {
        const ensured = yield* store.ensureConversation(acct, cid, {
          ...(str("title") ? { title: str("title") } : {}),
          ...(str("workspace") ? { workspace: str("workspace") } : {}),
          ...(str("sourceDevice") ? { sourceDevice: str("sourceDevice") } : {}),
          ...(str("teamId") ? { teamId: str("teamId") } : {}),
          ...(str("projectId") ? { projectId: str("projectId") } : {}),
          ...(str("branchName") ? { branchName: str("branchName") } : {}),
          ...(str("desktopHostId") ? { desktopHostId: str("desktopHostId") } : {}),
          ...(args["executionTarget"] === "cloud" || args["executionTarget"] === "desktop" ? { executionTarget: args["executionTarget"] } : {})
        }).pipe(Effect.mapError(mapStoreErr))
        return enrichConversationWire(ensured as unknown as Record<string, unknown>)
      }
      if (path === "conversations:updateMeta") {
        const updated = yield* store.updateConversationMeta(acct, cid, {
          ...(typeof args["title"] === "string" ? { title: args["title"] } : {}),
          ...(typeof args["pinned"] === "boolean" ? { pinned: args["pinned"] } : {}),
          ...(typeof args["archived"] === "boolean" ? { archived: args["archived"] } : {}),
          ...(typeof args["projectId"] === "string" ? { projectId: args["projectId"] } : {}),
          ...(typeof args["workspace"] === "string" ? { workspace: args["workspace"] } : {}),
          ...(typeof args["sourceDevice"] === "string" ? { sourceDevice: args["sourceDevice"] } : {}),
          ...(typeof args["branchName"] === "string" ? { branchName: args["branchName"] } : {})
        }).pipe(Effect.mapError(mapStoreErr))
        return enrichConversationWire(updated as unknown as Record<string, unknown>)
      }
    }

    if (path.startsWith("turns:")) {
      if (path === "turns:listRecoverableInternal") {
        if (!actor.isInternalAdmin) return yield* new SyncRpcHttpError({ status: 403, message: "Internal auth required." })
        const list = yield* store.listRecoverableTurns({
          maxAttempts: num("maxAttempts"), maxAgeMs: num("maxAgeMs"), limit: num("limit")
        }).pipe(Effect.mapError(mapStoreErr))
        return list.map((t) => enrichTurnWire(t as unknown as Record<string, unknown>))
      }
      if (path === "turns:claimTurnForResumeInternal") {
        if (!actor.isInternalAdmin) return yield* new SyncRpcHttpError({ status: 403, message: "Internal auth required." })
        const targetAcct = str("accountId") || actor.accountId
        const res = yield* store.claimTurnForResume(targetAcct, str("turnId"), {
          reason: str("reason") || "sandbox_resume", maxAttempts: num("maxAttempts"), cooldownMs: num("cooldownMs")
        }).pipe(Effect.mapError(mapStoreErr))
        return { ...res, turn: res.turn ? enrichTurnWire(res.turn as unknown as Record<string, unknown>) : null }
      }
      const acct = yield* resolveAcct()
      if (path === "turns:recordStart") {
        const cid = str("conversationId"); const tid = str("turnId")
        const existingConv = yield* findAccessibleConversationDocSql(db, acct, cid, false).pipe(Effect.mapError(mapStoreErr))
        if (!existingConv) {
          return yield* new SyncRpcHttpError({
            status: 404, message: `Conversation "${cid}" not found`,
            errorData: { _tag: "TurnConversationNotFoundError", code: "TurnConversationNotFoundError" }
          })
        }
        const reqObj = (typeof args["request"] === "object" && args["request"] !== null ? args["request"] : {}) as Record<string, unknown>
        const started = yield* store.recordTurnStart(acct, {
          id: tid, conversation: cid,
          request: {
            task: typeof reqObj["task"] === "string" ? reqObj["task"] : "",
            cwd: typeof reqObj["cwd"] === "string" ? reqObj["cwd"] : str("workspace"),
            ...(typeof reqObj["model"] === "string" ? { model: reqObj["model"] } : {}),
            ...(typeof reqObj["mode"] === "string" ? { mode: reqObj["mode"] } : {}),
            ...(typeof reqObj["effort"] === "string" ? { effort: reqObj["effort"] } : {}),
            ...(typeof reqObj["environmentId"] === "string" ? { environmentId: reqObj["environmentId"] } : {})
          },
          model: str("model") || "google/gemini-4-neon",
          compute: (str("compute") || "sandbox") as "cloud" | "local" | "sandbox",
          workspace: str("workspace")
        }).pipe(Effect.mapError(mapStoreErr))
        return { ...enrichTurnWire(started as unknown as Record<string, unknown>), costMsat: num("costMsat") ?? 0 }
      }
      if (path === "turns:updateCheckpoint") {
        const tid = str("turnId")
        const checkpointStorageId = str("checkpointStorageId") || undefined
        if (args["workspace"] !== undefined) {
          yield* store.saveTurnCheckpoint(acct, tid, args["workspace"] as WorkspaceCheckpoint).pipe(Effect.mapError(mapStoreErr))
        }
        if (str("checkpointRef") && args["gitCheckpoint"] !== undefined) {
          yield* store.saveTurnGitCheckpoint(acct, tid, str("checkpointRef"), args["gitCheckpoint"] as TurnGitCheckpoint).pipe(Effect.mapError(mapStoreErr))
        }
        const turnDoc = yield* findAccessibleTurnDocSql(db, acct, tid, false).pipe(Effect.mapError(mapStoreErr))
        if (!turnDoc) return yield* new SyncRpcHttpError({ status: 404, message: `Turn "${tid}" not found.` })
        if (checkpointStorageId) {
          yield* db.exec(
            `UPDATE ${q(turnsTable.sqlName)} SET ${q("checkpoint_storage_id")} = ? WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ?`,
            [checkpointStorageId, turnDoc.accountId, tid],
            { role: "write" }
          ).pipe(Effect.mapError(mapStoreErr))
        }
        return {
          ...enrichTurnWire(turnDoc as unknown as Record<string, unknown>),
          costMsat: 0,
          ...(checkpointStorageId ? { checkpointStorageId } : {})
        }
      }
    }

    if (path.startsWith("events:")) {
      const acct = yield* resolveAcct()
      if (path === "events:appendStreamDelta") {
        const cid = str("conversationId"); const tid = str("turnId")
        const convDoc = yield* findAccessibleConversationDocSql(db, acct, cid, false).pipe(Effect.mapError(mapStoreErr))
        const ownerAcct = convDoc?.accountId ?? acct
        const deltaKind = (str("kind") === "thinking_delta" ? "thinking_delta" : "text_delta") as "text_delta" | "thinking_delta"
        const explicitSeq = num("deltaSeq")
        let nextSeq = explicitSeq && explicitSeq > 0 ? Math.trunc(explicitSeq) : 1
        if (!explicitSeq) {
          const existing = yield* listStreamDeltasSql({ db, ownerAccountId: ownerAcct, turnId: tid }).pipe(Effect.mapError(mapStoreErr))
          nextSeq = (existing[existing.length - 1]?.deltaSeq ?? 0) + 1
        }
        const saved = yield* appendStreamDeltaSql({
          db, accountId: ownerAcct, conversationId: cid, turnId: tid, deltaSeq: nextSeq,
          kind: deltaKind,
          text: typeof args["ciphertextEnvelope"] === "string" ? "" : typeof args["text"] === "string" ? args["text"] : "",
          ...(typeof args["encryptionTier"] === "string" ? { encryptionTier: args["encryptionTier"] as never } : {}),
          ...(num("keyEpoch") !== undefined ? { keyEpoch: num("keyEpoch")! } : {}),
          ...(typeof args["ciphertextEnvelope"] === "string" ? { ciphertextEnvelope: args["ciphertextEnvelope"] } : {}),
          ...(typeof args["deviceId"] === "string" ? { deviceId: args["deviceId"] } : {}),
          ...(num("deviceOpSeq") !== undefined ? { deviceOpSeq: num("deviceOpSeq")! } : {}),
          createdMs: nowMs
        }).pipe(Effect.mapError(mapStoreErr))
        yield* publishConversationStreamDelta(broadcastHub, {
          conversationId: cid, turnId: tid, deltaSeq: nextSeq, kind: deltaKind, text: saved.text, createdMs: saved.createdMs
        }).pipe(Effect.ignore)
        yield* liveQueryInvalidator.invalidateTopics([`conversation:snapshot:${cid}`]).pipe(Effect.ignore)
        return saved
      }
      if (path === "events:appendEvent") {
        const cid = str("conversationId") || str("conversation")
        const tid = str("turnId") || str("turn")
        const convDoc = yield* findAccessibleConversationDocSql(db, acct, cid, false).pipe(Effect.mapError(mapStoreErr))
        if (!convDoc) {
          return yield* new SyncRpcHttpError({
            status: 404, message: `Conversation "${cid}" not found`,
            errorData: { _tag: "EventConversationNotFoundError", code: "EventConversationNotFoundError" }
          })
        }
        const callerBlobId = str("blobStorageId") || undefined
        const callerBlobLen = num("blobByteLength")
        const appended = yield* store.appendEvent(acct, {
          conversation: cid, turn: tid,
          event: {
            kind: (str("kind") || "text_delta") as CloudEventKind,
            text: typeof args["text"] === "string" ? args["text"] : "",
            ...(typeof args["toolId"] === "string" ? { toolId: args["toolId"] } : {}),
            ...(typeof args["toolName"] === "string" ? { toolName: args["toolName"] } : {}),
            ...(typeof args["toolArgs"] === "string" ? { toolArgs: args["toolArgs"] } : {}),
            ...(typeof args["diff"] === "string" ? { diff: args["diff"] } : {}),
            ...(typeof args["failed"] === "boolean" ? { failed: args["failed"] } : {}),
            ...(typeof args["approvalStatus"] === "string" ? { approvalStatus: args["approvalStatus"] as never } : {}),
            ...(num("ticket") !== undefined ? { ticket: num("ticket")! } : {}),
            ...(typeof args["question"] === "boolean" ? { question: args["question"] } : {}),
            ...(Array.isArray(args["options"]) ? { options: args["options"].map(String) } : {}),
            ...(args["usage"] && typeof args["usage"] === "object" ? { usage: args["usage"] as never } : {}),
            ...(typeof args["stopReason"] === "string" ? { stopReason: args["stopReason"] } : {}),
            createdAtMs: num("createdMs") ?? nowMs
          },
          compute: (str("compute") || "sandbox") as "cloud" | "local" | "sandbox",
          model: str("model"), costMsat: num("costMsat") ?? 0,
          sourceDevice: str("sourceDevice") || "cloud-sandbox", workspace: str("workspace")
        }).pipe(Effect.mapError(mapStoreErr))
        if (callerBlobId) {
          yield* db.exec(
            `UPDATE ${q(turnEventsTable.sqlName)} SET ${q("blob_storage_id")} = ?, ${q("blob_byte_length")} = ? WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("sequence")} = ?`,
            [callerBlobId, callerBlobLen ?? null, convDoc.accountId, cid, appended.sequence],
            { role: "write" }
          ).pipe(Effect.mapError(mapStoreErr))
        }
        return {
          ...enrichEventWire(appended as unknown as Record<string, unknown>, convDoc.accountId),
          ...(callerBlobId ? { blobStorageId: callerBlobId } : {}),
          ...(callerBlobLen !== undefined ? { blobByteLength: callerBlobLen } : {})
        }
      }
      if (path === "events:compactStreamDeltas") {
        const cid = str("conversationId"); const tid = str("turnId")
        const convDoc = yield* findAccessibleConversationDocSql(db, acct, cid, false).pipe(Effect.mapError(mapStoreErr))
        if (!convDoc) {
          return yield* new SyncRpcHttpError({
            status: 404, message: `Conversation "${cid}" not found`,
            errorData: { _tag: "EventConversationNotFoundError", code: "EventConversationNotFoundError" }
          })
        }
        const deltas = yield* listStreamDeltasSql({ db, ownerAccountId: convDoc.accountId, turnId: tid }).pipe(Effect.mapError(mapStoreErr))
        if (deltas.length === 0) return { compactedDeltas: 0, createdEvents: 0, lastEventSeq: convDoc.lastEventSeq }
        const runs: Array<{
          kind: "text_delta" | "thinking_delta"
          text: string
          createdMs: number
          encryptionTier?: (typeof deltas)[number]["encryptionTier"]
          keyEpoch?: number | undefined
          ciphertextEnvelope?: string | undefined
          deviceId?: string | undefined
          deviceOpSeq?: number | undefined
        }> = []
        for (const d of deltas) {
          const k: "text_delta" | "thinking_delta" = d.kind === "thinking_delta" ? "thinking_delta" : "text_delta"
          const prev = runs[runs.length - 1]
          if (
            prev &&
            prev.kind === k &&
            prev.ciphertextEnvelope === undefined &&
            d.ciphertextEnvelope === undefined
          ) {
            prev.text += d.text
          } else {
            runs.push({
              kind: k,
              text: d.ciphertextEnvelope !== undefined ? "" : d.text,
              createdMs: d.createdMs,
              ...(d.encryptionTier !== undefined ? { encryptionTier: d.encryptionTier } : {}),
              ...(d.keyEpoch !== undefined ? { keyEpoch: d.keyEpoch } : {}),
              ...(d.ciphertextEnvelope !== undefined ? { ciphertextEnvelope: d.ciphertextEnvelope } : {}),
              ...(d.deviceId !== undefined ? { deviceId: d.deviceId } : {}),
              ...(d.deviceOpSeq !== undefined ? { deviceOpSeq: d.deviceOpSeq } : {})
            })
          }
        }
        let lastSeq = convDoc.lastEventSeq
        for (const run of runs) {
          const ev = yield* store.appendEvent(acct, {
            conversation: cid, turn: tid,
            event: {
              kind: run.kind,
              text: run.text,
              createdAtMs: run.createdMs,
              ...(run.encryptionTier !== undefined ? { encryptionTier: run.encryptionTier } : {}),
              ...(run.keyEpoch !== undefined ? { keyEpoch: run.keyEpoch } : {}),
              ...(run.ciphertextEnvelope !== undefined ? { ciphertextEnvelope: run.ciphertextEnvelope } : {}),
              ...(run.deviceId !== undefined ? { deviceId: run.deviceId } : {}),
              ...(run.deviceOpSeq !== undefined ? { deviceOpSeq: run.deviceOpSeq } : {})
            },
            compute: (str("compute") || "sandbox") as "cloud" | "local" | "sandbox",
            model: str("model"), sourceDevice: str("sourceDevice") || "cloud-sandbox", workspace: str("workspace")
          }).pipe(Effect.mapError(mapStoreErr))
          lastSeq = ev.sequence
        }
        yield* clearStreamDeltasForTurnSql(db, convDoc.accountId, tid).pipe(Effect.mapError(mapStoreErr))
        return { compactedDeltas: deltas.length, createdEvents: runs.length, lastEventSeq: lastSeq }
      }
      if (path === "events:listEvents") {
        const cid = str("conversationId") || str("conversation")
        const convDoc = yield* findAccessibleConversationDocSql(db, acct, cid, false).pipe(Effect.mapError(mapStoreErr))
        if (!convDoc) return []
        const afterSeq = num("afterSeq") ?? 0
        const cap = Math.max(1, Math.min(2_000, Math.trunc(num("limit") ?? 500)))
        const rawDocs = yield* queryCatalogDocs<TurnEventSqlDoc>(
          db, turnEventsTable,
          `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("sequence")} > ? ORDER BY ${q("sequence")} ASC LIMIT ?`,
          [convDoc.accountId, cid, afterSeq, cap]
        ).pipe(Effect.mapError(mapStoreErr))
        return rawDocs.map((d) => ({
          ...d,
          accountId: d.accountId,
          conversationId: d.conversationId,
          turnId: d.turnId,
          createdMs: d.createdMs
        }))
      }
      if (path === "events:listStreamDeltas") {
        const tid = str("turnId")
        const turnDoc = yield* findAccessibleTurnDocSql(db, acct, tid, false).pipe(Effect.mapError(mapStoreErr))
        const ownerAcct = turnDoc?.accountId ?? acct
        const afterDeltaSeq = num("afterDeltaSeq") ?? 0
        const deltas = yield* listStreamDeltasSql({ db, ownerAccountId: ownerAcct, turnId: tid }).pipe(Effect.mapError(mapStoreErr))
        return deltas.filter((d) => d.deltaSeq > afterDeltaSeq)
      }
    }

    if (path === "snapshots:getSessionSnapshot") {
      const acct = yield* resolveAcct()
      const snap = yield* getSessionSnapshotWireSql({
        db, blobRegistry, ...(encOpts ? { options: encOpts } : {}), accountId: acct, conversationId: str("conversationId")
      }).pipe(Effect.mapError(mapStoreErr))
      const ownerAcct = snap.conversation?.account ?? acct
      return {
        conversation: snap.conversation ? enrichConversationWire(snap.conversation as unknown as Record<string, unknown>) : null,
        events: snap.events.map((e) => enrichEventWire(e as unknown as Record<string, unknown>, ownerAcct)),
        streamDeltas: snap.streamDeltas,
        latestTurn: snap.latestTurn ? enrichTurnWire(snap.latestTurn as unknown as Record<string, unknown>) : null
      }
    }
    if (path === "snapshots:saveTurnGitCheckpointInternal") {
      const acct = yield* resolveAcct()
      const tid = str("turnId"); const checkpointRef = str("checkpointRef")
      const gitCheckpoint = args["gitCheckpoint"] as TurnGitCheckpoint
      yield* store.saveTurnGitCheckpoint(acct, tid, checkpointRef, gitCheckpoint).pipe(Effect.mapError(mapStoreErr))
      return { updated: true, turnId: tid, checkpointRef }
    }

    if (path === "sync:applySync") {
      const acct = yield* resolveAcct()
      const rawEvents = Array.isArray(args["events"]) ? (args["events"] as ReadonlyArray<Record<string, unknown>>) : []
      const mappedEvents: ReadonlyArray<CloudSyncEventInput> = rawEvents.map((ev) => ({
        ...(ev as unknown as CloudSyncEventInput),
        createdAtMs: typeof ev["createdAtMs"] === "number" ? ev["createdAtMs"] : typeof ev["createdMs"] === "number" ? ev["createdMs"] : undefined
      }))
      const syncReq: CloudSyncRequest = {
        ...(args as unknown as CloudSyncRequest),
        operation: str("operation"),
        conversation: str("conversation") || str("conversationId"),
        events: mappedEvents
      }
      const reply = yield* store.applySync(acct, syncReq).pipe(Effect.mapError(mapStoreErr))
      return { ...reply, lastEventSeq: reply.lastEventId }
    }

    if (path.startsWith("e2eeDevices:")) {
      const acct = yield* resolveAcct()
      const repo = makeE2eeDevicesRepository({ db, liveQueryInvalidator })
      if (path === "e2eeDevices:registerE2eeDevice") return yield* repo.registerDevice(acct, args as never).pipe(Effect.mapError(mapStoreErr))
      if (path === "e2eeDevices:approveE2eeDevice") return yield* repo.approveDevice(acct, args as never).pipe(Effect.mapError(mapStoreErr))
      if (path === "e2eeDevices:revokeE2eeDevice") return yield* repo.revokeDevice(acct, args as never).pipe(Effect.mapError(mapStoreErr))
      if (path === "e2eeDevices:listE2eeDevices" || path === "e2eeDevices:list") {
        return yield* repo.listDevices(acct, { includeRevoked: args["includeRevoked"] === true }).pipe(Effect.mapError(mapStoreErr))
      }
      if (path === "e2eeDevices:getEpochChain") return yield* repo.getEpochChain(acct, args as never).pipe(Effect.mapError(mapStoreErr))
      if (path === "e2eeDevices:getDeviceKeyBundle") return yield* repo.getDeviceKeyBundle(acct, args as never).pipe(Effect.mapError(mapStoreErr))
      if (path === "e2eeDevices:uploadDeviceKeyBundle") return yield* repo.uploadDeviceKeyBundle(acct, args as never).pipe(Effect.mapError(mapStoreErr))
    }

    return yield* dispatchDomainAccountTeamAndFleetRpc({
      kind, path, args, actorAccountId: actor.accountId, isInternalAdmin: actor.isInternalAdmin,
      db, blobRegistry, broadcastHub, liveQueryInvalidator
    })
  })
