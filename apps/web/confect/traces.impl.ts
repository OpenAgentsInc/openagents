import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter, Storage } from "./_generated/services";
import type atifTracesTable from "./_generated/tables/atifTraces";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  canListConversationInScope,
  conversationPermission,
  resolveTeamRoleForAccount,
  sanitizeConversationMembersForTeam,
} from "./shared/conversationAccess";
import tracesSpec, {
  InvalidTraceInputError,
  TraceUploadNotFoundError,
} from "./traces.spec";

const UPLOAD_TTL_MS = 60 * 60 * 1000; // 1 hour

type TraceDoc = typeof atifTracesTable.Doc.Type;

const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0
    ? Math.floor(nowMs)
    : Date.now();

const clampLimit = (limit: number | undefined, max = 500, def = 100): number =>
  limit !== undefined && Number.isFinite(limit)
    ? Math.min(max, Math.max(1, Math.floor(limit)))
    : def;

const findAccessibleTraceDoc = (
  accountId: string,
  traceId: string,
  requireWrite = false,
): Effect.Effect<TraceDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const byTrace = yield* reader
      .table("atifTraces")
      .index("by_trace_id", (q) => q.eq("traceId", traceId))
      .take(8)
      .pipe(Effect.orDie);
    const candidates =
      byTrace.length > 0
        ? byTrace
        : yield* reader
            .table("atifTraces")
            .index("by_account_trace_id", (q) =>
              q.eq("accountId", accountId).eq("traceId", traceId),
            )
            .take(1)
            .pipe(Effect.orDie);

    for (const doc of candidates) {
      const role =
        doc.teamId !== undefined && doc.teamId.length > 0
          ? yield* resolveTeamRoleForAccount(accountId, doc.teamId)
          : null;
      const perm = conversationPermission(
        {
          accountId: doc.accountId,
          teamId: doc.teamId,
          access: doc.access,
          memberAccountIds: doc.memberAccountIds,
        },
        accountId,
        role,
      );
      if (requireWrite ? perm.canWrite : perm.canRead) {
        return doc;
      }
    }
    return null;
  });

const listTracesForAccount = (
  accountId: string,
  sourceHarness:
    | "antigravity"
    | "claude"
    | "codex"
    | "openagents"
    | "opencode"
    | "custom"
    | undefined,
  limit: number | undefined,
  teamId?: string | undefined,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const cap = clampLimit(limit, 500, 100);
    const cleanTeam = teamId?.trim() ?? "";

    if (cleanTeam.length > 0) {
      const role = yield* resolveTeamRoleForAccount(accountId, cleanTeam);
      if (role === null) return [];
      const scanCap = Math.min(cap * 4, 500);
      const rows = yield* reader
        .table("atifTraces")
        .index("by_team_uploaded", (q) => q.eq("teamId", cleanTeam), "desc")
        .take(scanCap)
        .pipe(Effect.orDie);
      return rows
        .filter(
          (doc) =>
            (sourceHarness === undefined ||
              doc.sourceHarness === sourceHarness) &&
            canListConversationInScope(
              {
                accountId: doc.accountId,
                teamId: cleanTeam,
                access: doc.access,
                memberAccountIds: doc.memberAccountIds,
              },
              accountId,
              role,
            ),
        )
        .slice(0, cap);
    }

    const rows =
      sourceHarness !== undefined
        ? yield* reader
            .table("atifTraces")
            .index(
              "by_account_source_uploaded",
              (q) =>
                q.eq("accountId", accountId).eq("sourceHarness", sourceHarness),
              "desc",
            )
            .take(cap)
            .pipe(Effect.orDie)
        : yield* reader
            .table("atifTraces")
            .index(
              "by_account_uploaded",
              (q) => q.eq("accountId", accountId),
              "desc",
            )
            .take(cap)
            .pipe(Effect.orDie);

    return rows;
  });

const listTraces = FunctionImpl.make(
  schema,
  tracesSpec,
  "listTraces",
  ({ sourceHarness, teamId, limit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listTracesForAccount(
        account.accountId,
        sourceHarness,
        limit,
        teamId,
      );
    }),
);

const getTrace = FunctionImpl.make(
  schema,
  tracesSpec,
  "getTrace",
  ({ traceId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* findAccessibleTraceDoc(account.accountId, traceId, false);
    }),
);

const upsertTraceInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "upsertTraceInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const now = resolveNowMs(params.nowMs);
      const cleanTeam = params.teamId?.trim() || undefined;

      const existingRows = yield* reader
        .table("atifTraces")
        .index("by_account_digest", (q) =>
          q
            .eq("accountId", params.accountId)
            .eq("artifactSha256", params.artifactSha256),
        )
        .take(8)
        .pipe(Effect.orDie);

      const existing = existingRows.find(
        (r) => (r.teamId ?? undefined) === cleanTeam,
      );
      if (existing) {
        if (
          params.blobStorageId !== undefined &&
          params.blobStorageId !== existing.blobStorageId
        ) {
          yield* storage.delete(params.blobStorageId).pipe(Effect.ignore);
        }
        return { created: false, doc: existing };
      }

      const sanitizedAcl = yield* sanitizeConversationMembersForTeam({
        teamId: cleanTeam,
        access: params.access,
        memberAccountIds: params.memberAccountIds,
        ownerAccountId: params.accountId,
      });

      const id = yield* writer
        .table("atifTraces")
        .insert({
          traceId: params.traceId,
          accountId: params.accountId,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          ...(sanitizedAcl.access !== undefined
            ? { access: sanitizedAcl.access }
            : {}),
          ...(sanitizedAcl.memberAccountIds !== undefined
            ? { memberAccountIds: sanitizedAcl.memberAccountIds }
            : {}),
          schemaVersion: params.schemaVersion,
          trajectoryId: params.trajectoryId,
          externalSessionId: params.externalSessionId,
          sourceHarness: params.sourceHarness,
          title: params.title,
          project: params.project,
          ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
          ...(params.gitBranch !== undefined
            ? { gitBranch: params.gitBranch }
            : {}),
          agentName: params.agentName,
          modelNames: params.modelNames,
          toolNames: params.toolNames,
          tags: params.tags,
          state: params.state,
          stepCount: params.stepCount,
          turnCount: params.turnCount,
          toolCallCount: params.toolCallCount,
          failedToolCallCount: params.failedToolCallCount,
          promptTokens: params.promptTokens,
          completionTokens: params.completionTokens,
          cachedTokens: params.cachedTokens,
          costUsdMicros: params.costUsdMicros,
          byteLength: params.byteLength,
          artifactSha256: params.artifactSha256,
          stepsDigest: params.stepsDigest,
          ...(params.startedAt !== undefined
            ? { startedAt: params.startedAt }
            : {}),
          ...(params.endedAt !== undefined ? { endedAt: params.endedAt } : {}),
          searchText: params.searchText,
          ...(params.rawAtif !== undefined ? { rawAtif: params.rawAtif } : {}),
          ...(params.blobStorageId !== undefined
            ? { blobStorageId: params.blobStorageId }
            : {}),
          uploadedMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const created = yield* reader
        .table("atifTraces")
        .get(id)
        .pipe(Effect.orDie);
      if (!created) {
        return yield* InvalidTraceInputError.make({
          code: "insert_failed",
          reason: "Inserted ATIF trace could not be reloaded.",
        });
      }
      return { created: true, doc: created };
    }),
);

const checkDigestsInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "checkDigestsInternal",
  ({ accountId, digests }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const matches: Array<{
        readonly artifactSha256: string;
        readonly traceId: string;
      }> = [];
      const capped = digests.slice(0, 200);
      for (const digest of capped) {
        const clean = digest.trim().toLowerCase();
        if (clean.length !== 64) continue;
        const rows = yield* reader
          .table("atifTraces")
          .index("by_account_digest", (q) =>
            q.eq("accountId", accountId).eq("artifactSha256", clean),
          )
          .take(1)
          .pipe(Effect.orDie);
        const found = rows[0];
        if (found) {
          matches.push({ artifactSha256: clean, traceId: found.traceId });
        }
      }
      return matches;
    }),
);

const listTracesInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "listTracesInternal",
  ({ accountId, sourceHarness, teamId, limit }) =>
    listTracesForAccount(accountId, sourceHarness, limit, teamId),
);

const getTraceInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "getTraceInternal",
  ({ accountId, traceId }) => findAccessibleTraceDoc(accountId, traceId, false),
);

const deleteTraceInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "deleteTraceInternal",
  ({ accountId, traceId }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const found = yield* findAccessibleTraceDoc(accountId, traceId, true);
      if (!found || found.accountId !== accountId) return { deleted: false };
      if (found.blobStorageId !== undefined) {
        yield* storage.delete(found.blobStorageId).pipe(Effect.ignore);
      }
      yield* writer.table("atifTraces").delete(found._id).pipe(Effect.orDie);
      return { deleted: true };
    }),
);

const generateTraceUploadUrlInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "generateTraceUploadUrlInternal",
  () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const url = yield* storage.generateUploadUrl;
      return url.toString();
    }),
);

const getTraceBlobUrlInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "getTraceBlobUrlInternal",
  ({ storageId }) =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      return yield* storage.getUrl(storageId).pipe(
        Effect.map((u) => u.toString()),
        Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
      );
    }),
);

const startChunkUploadInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "startChunkUploadInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = resolveNowMs(params.nowMs);
      if (params.totalChunks < 1 || params.totalChunks > 32) {
        return yield* InvalidTraceInputError.make({
          code: "invalid_total_chunks",
          reason: "totalChunks must be between 1 and 32.",
        });
      }
      const cleanTeam = params.teamId?.trim() || undefined;
      const sanitizedAcl = yield* sanitizeConversationMembersForTeam({
        teamId: cleanTeam,
        access: params.access,
        memberAccountIds: params.memberAccountIds,
        ownerAccountId: params.accountId,
      });
      const id = yield* writer
        .table("atifTraceUploads")
        .insert({
          uploadId: params.uploadId,
          accountId: params.accountId,
          ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
          ...(sanitizedAcl.access !== undefined
            ? { access: sanitizedAcl.access }
            : {}),
          ...(sanitizedAcl.memberAccountIds !== undefined
            ? { memberAccountIds: sanitizedAcl.memberAccountIds }
            : {}),
          ...(params.sourceHarness !== undefined
            ? { sourceHarness: params.sourceHarness }
            : {}),
          ...(params.externalSessionId !== undefined
            ? { externalSessionId: params.externalSessionId }
            : {}),
          ...(params.project !== undefined ? { project: params.project } : {}),
          ...(params.title !== undefined ? { title: params.title } : {}),
          tags: params.tags,
          totalChunks: params.totalChunks,
          totalBytes: params.totalBytes,
          expectedSha256: params.expectedSha256,
          createdMs: now,
          expiresMs: now + UPLOAD_TTL_MS,
        })
        .pipe(Effect.orDie);
      const doc = yield* reader
        .table("atifTraceUploads")
        .get(id)
        .pipe(Effect.orDie);
      if (!doc) {
        return yield* InvalidTraceInputError.make({
          code: "upload_create_failed",
          reason: "Could not load created upload session.",
        });
      }
      return doc;
    }),
);

const putUploadChunkInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "putUploadChunkInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = resolveNowMs(params.nowMs);
      const uploads = yield* reader
        .table("atifTraceUploads")
        .index("by_account_upload_id", (q) =>
          q
            .eq("accountId", params.accountId)
            .eq("uploadId", params.uploadId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const upload = uploads[0];
      if (!upload) {
        return yield* TraceUploadNotFoundError.make({
          uploadId: params.uploadId,
        });
      }
      if (params.chunkIndex < 0 || params.chunkIndex >= upload.totalChunks) {
        return yield* InvalidTraceInputError.make({
          code: "invalid_chunk_index",
          reason: `chunkIndex ${params.chunkIndex} out of range 0..${upload.totalChunks - 1}.`,
        });
      }
      const existing = yield* reader
        .table("atifTraceUploadChunks")
        .index("by_account_upload_chunk", (q) =>
          q
            .eq("accountId", params.accountId)
            .eq("uploadId", params.uploadId)
            .eq("chunkIndex", params.chunkIndex),
        )
        .take(1)
        .pipe(Effect.orDie);
      if (existing[0]) {
        yield* writer
          .table("atifTraceUploadChunks")
          .patch(existing[0]._id, {
            sha256: params.sha256,
            data: params.data,
            byteLength: params.byteLength,
            createdMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("atifTraceUploadChunks")
          .insert({
            uploadId: params.uploadId,
            accountId: params.accountId,
            chunkIndex: params.chunkIndex,
            sha256: params.sha256,
            data: params.data,
            byteLength: params.byteLength,
            createdMs: now,
          })
          .pipe(Effect.orDie);
      }
      return { ok: true as const, chunkIndex: params.chunkIndex };
    }),
);

const getChunkUploadInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "getChunkUploadInternal",
  ({ accountId, uploadId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const uploads = yield* reader
        .table("atifTraceUploads")
        .index("by_account_upload_id", (q) =>
          q.eq("accountId", accountId).eq("uploadId", uploadId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const upload = uploads[0];
      if (!upload) return null;
      const chunks = yield* reader
        .table("atifTraceUploadChunks")
        .index("by_upload", (q) => q.eq("uploadId", uploadId))
        .collect()
        .pipe(Effect.orDie);
      const sorted = [...chunks]
        .filter((c) => c.accountId === accountId)
        .sort((a, b) => a.chunkIndex - b.chunkIndex)
        .map((c) => ({
          chunkIndex: c.chunkIndex,
          sha256: c.sha256,
          data: c.data,
          byteLength: c.byteLength,
        }));
      return { upload, chunks: sorted };
    }),
);

const cleanupChunkUploadInternal = FunctionImpl.make(
  schema,
  tracesSpec,
  "cleanupChunkUploadInternal",
  ({ accountId, uploadId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const chunks = yield* reader
        .table("atifTraceUploadChunks")
        .index("by_upload", (q) => q.eq("uploadId", uploadId))
        .collect()
        .pipe(Effect.orDie);
      for (const c of chunks) {
        if (c.accountId === accountId) {
          yield* writer
            .table("atifTraceUploadChunks")
            .delete(c._id)
            .pipe(Effect.orDie);
        }
      }
      const uploads = yield* reader
        .table("atifTraceUploads")
        .index("by_account_upload_id", (q) =>
          q.eq("accountId", accountId).eq("uploadId", uploadId),
        )
        .take(1)
        .pipe(Effect.orDie);
      if (uploads[0]) {
        yield* writer
          .table("atifTraceUploads")
          .delete(uploads[0]._id)
          .pipe(Effect.orDie);
      }
      return null;
    }),
);

export default GroupImpl.make(schema, tracesSpec).pipe(
  Layer.provide(listTraces),
  Layer.provide(getTrace),
  Layer.provide(upsertTraceInternal),
  Layer.provide(checkDigestsInternal),
  Layer.provide(listTracesInternal),
  Layer.provide(getTraceInternal),
  Layer.provide(deleteTraceInternal),
  Layer.provide(generateTraceUploadUrlInternal),
  Layer.provide(getTraceBlobUrlInternal),
  Layer.provide(startChunkUploadInternal),
  Layer.provide(putUploadChunkInternal),
  Layer.provide(getChunkUploadInternal),
  Layer.provide(cleanupChunkUploadInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
