import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter, Storage } from "./_generated/services";
import cloudMirrorSpec from "./cloudMirror.spec";

const generateMirrorUploadUrlInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "generateMirrorUploadUrlInternal",
  () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const url = yield* storage.generateUploadUrl;
      return url.toString();
    }),
);

const upsertKeyRingInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "upsertKeyRingInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("cloudMirrorKeyRings")
        .index("by_owner", (q) => q.eq("ownerAccountId", params.ownerAccountId))
        .take(1)
        .pipe(Effect.orDie);
      const prev = existing[0];
      if (prev) {
        yield* writer
          .table("cloudMirrorKeyRings")
          .patch(prev._id, {
            keyEpoch: params.keyEpoch,
            wrappedKeyBase64Url: params.wrappedKeyBase64Url,
            ivBase64Url: params.ivBase64Url,
            prfSaltBase64Url: params.prfSaltBase64Url,
            credentialId: params.credentialId,
            updatedAtMs: params.updatedAtMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("cloudMirrorKeyRings")
          .get(prev._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("cloudMirrorKeyRings")
        .insert({
          ownerAccountId: params.ownerAccountId,
          keyEpoch: params.keyEpoch,
          wrappedKeyBase64Url: params.wrappedKeyBase64Url,
          ivBase64Url: params.ivBase64Url,
          prfSaltBase64Url: params.prfSaltBase64Url,
          ...(params.credentialId !== undefined
            ? { credentialId: params.credentialId }
            : {}),
          updatedAtMs: params.updatedAtMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("cloudMirrorKeyRings")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getKeyRingInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "getKeyRingInternal",
  ({ ownerAccountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("cloudMirrorKeyRings")
        .index("by_owner", (q) => q.eq("ownerAccountId", ownerAccountId))
        .take(1)
        .pipe(Effect.orDie);
      return rows[0] ?? null;
    }),
);

const upsertMirroredSessionInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "upsertMirroredSessionInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const existingRows = yield* reader
        .table("cloudMirroredSessions")
        .index("by_owner_origin", (q) =>
          q
            .eq("ownerAccountId", params.ownerAccountId)
            .eq("originHostId", params.originHostId)
            .eq("originSessionId", params.originSessionId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const prev = existingRows[0];
      if (prev) {
        if (
          prev.transcriptBlobStorageId !== undefined &&
          prev.transcriptBlobStorageId !== params.transcriptBlobStorageId
        ) {
          yield* storage.delete(prev.transcriptBlobStorageId).pipe(Effect.ignore);
        }
        yield* writer
          .table("cloudMirroredSessions")
          .patch(prev._id, {
            hostName: params.hostName,
            platform: params.platform,
            harness: params.harness,
            keyEpoch: params.keyEpoch,
            latestSeq: params.latestSeq,
            updatedAtMs: params.updatedAtMs,
            oa3eSummaryWire: params.oa3eSummaryWire,
            inlineOa3eTranscriptWire: params.inlineOa3eTranscriptWire,
            transcriptBlobStorageId: params.transcriptBlobStorageId,
            handoffCheckpointJson: params.handoffCheckpointJson,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("cloudMirroredSessions")
          .get(prev._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("cloudMirroredSessions")
        .insert({
          ownerAccountId: params.ownerAccountId,
          originHostId: params.originHostId,
          originSessionId: params.originSessionId,
          hostName: params.hostName,
          platform: params.platform,
          harness: params.harness,
          keyEpoch: params.keyEpoch,
          latestSeq: params.latestSeq,
          updatedAtMs: params.updatedAtMs,
          oa3eSummaryWire: params.oa3eSummaryWire,
          ...(params.inlineOa3eTranscriptWire !== undefined
            ? { inlineOa3eTranscriptWire: params.inlineOa3eTranscriptWire }
            : {}),
          ...(params.transcriptBlobStorageId !== undefined
            ? { transcriptBlobStorageId: params.transcriptBlobStorageId }
            : {}),
          ...(params.handoffCheckpointJson !== undefined
            ? { handoffCheckpointJson: params.handoffCheckpointJson }
            : {}),
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("cloudMirroredSessions")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const listMirroredSessionsInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "listMirroredSessionsInternal",
  ({ ownerAccountId, originHostId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        limit !== undefined && Number.isFinite(limit)
          ? Math.min(200, Math.max(1, Math.floor(limit)))
          : 100;
      if (originHostId !== undefined && originHostId.trim().length > 0) {
        const rows = yield* reader
          .table("cloudMirroredSessions")
          .index("by_owner_origin", (q) =>
            q.eq("ownerAccountId", ownerAccountId).eq("originHostId", originHostId),
          )
          .take(cap)
          .pipe(Effect.orDie);
        return [...rows].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      }
      return yield* reader
        .table("cloudMirroredSessions")
        .index(
          "by_owner_updated",
          (q) => q.eq("ownerAccountId", ownerAccountId),
          "desc",
        )
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const getMirroredSessionInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "getMirroredSessionInternal",
  ({ ownerAccountId, originHostId, originSessionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const storage = yield* Storage;
      const rows = yield* reader
        .table("cloudMirroredSessions")
        .index("by_owner_origin", (q) =>
          q
            .eq("ownerAccountId", ownerAccountId)
            .eq("originHostId", originHostId)
            .eq("originSessionId", originSessionId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const doc = rows[0];
      if (!doc) return null;

      let blobUrl: string | null = null;
      if (doc.transcriptBlobStorageId !== undefined) {
        blobUrl = yield* storage.getUrl(doc.transcriptBlobStorageId).pipe(
          Effect.map((u) => u.toString()),
          Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
        );
      }
      return { doc, blobUrl };
    }),
);

const markContinuedConversationInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "markContinuedConversationInternal",
  ({
    ownerAccountId,
    originHostId,
    originSessionId,
    continuedConversationId,
    updatedAtMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const rows = yield* reader
        .table("cloudMirroredSessions")
        .index("by_owner_origin", (q) =>
          q
            .eq("ownerAccountId", ownerAccountId)
            .eq("originHostId", originHostId)
            .eq("originSessionId", originSessionId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const doc = rows[0];
      if (!doc) return { updated: false };
      yield* writer
        .table("cloudMirroredSessions")
        .patch(doc._id, {
          continuedConversationId,
          updatedAtMs,
        })
        .pipe(Effect.orDie);
      return { updated: true };
    }),
);

const deleteMirroredSessionInternal = FunctionImpl.make(
  schema,
  cloudMirrorSpec,
  "deleteMirroredSessionInternal",
  ({ ownerAccountId, originHostId, originSessionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const rows = yield* reader
        .table("cloudMirroredSessions")
        .index("by_owner_origin", (q) =>
          q
            .eq("ownerAccountId", ownerAccountId)
            .eq("originHostId", originHostId)
            .eq("originSessionId", originSessionId),
        )
        .take(1)
        .pipe(Effect.orDie);
      const doc = rows[0];
      if (!doc) return { deleted: false };
      if (doc.transcriptBlobStorageId !== undefined) {
        yield* storage.delete(doc.transcriptBlobStorageId).pipe(Effect.ignore);
      }
      yield* writer
        .table("cloudMirroredSessions")
        .delete(doc._id)
        .pipe(Effect.orDie);
      return { deleted: true };
    }),
);

export default GroupImpl.make(schema, cloudMirrorSpec).pipe(
  Layer.provide(generateMirrorUploadUrlInternal),
  Layer.provide(upsertKeyRingInternal),
  Layer.provide(getKeyRingInternal),
  Layer.provide(upsertMirroredSessionInternal),
  Layer.provide(listMirroredSessionsInternal),
  Layer.provide(getMirroredSessionInternal),
  Layer.provide(markContinuedConversationInternal),
  Layer.provide(deleteMirroredSessionInternal),
  GroupImpl.finalize,
);
