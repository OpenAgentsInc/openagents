import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter, Storage } from "./_generated/services";
import sharesSpec, { ShareAlreadyExistsError } from "./shares.spec";

const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0
    ? Math.floor(nowMs)
    : Date.now();

const generateShareUploadUrlInternal = FunctionImpl.make(
  schema,
  sharesSpec,
  "generateShareUploadUrlInternal",
  () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const url = yield* storage.generateUploadUrl;
      return url.toString();
    }),
);

const createShareInternal = FunctionImpl.make(
  schema,
  sharesSpec,
  "createShareInternal",
  (params) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("sharedSessionSnapshots")
        .index("by_share_id", (q) => q.eq("shareId", params.shareId))
        .take(1)
        .pipe(Effect.orDie);
      if (existing.length > 0) {
        return yield* Effect.fail(
          new ShareAlreadyExistsError({ shareId: params.shareId }),
        );
      }

      const id = yield* writer
        .table("sharedSessionSnapshots")
        .insert({
          shareId: params.shareId,
          ...(params.ownerAccountId !== undefined
            ? { ownerAccountId: params.ownerAccountId }
            : {}),
          visibility: params.visibility,
          ...(params.encryptionAlg !== undefined
            ? { encryptionAlg: params.encryptionAlg }
            : {}),
          ...(params.ivBase64Url !== undefined
            ? { ivBase64Url: params.ivBase64Url }
            : {}),
          ...(params.inlineCiphertext !== undefined
            ? { inlineCiphertext: params.inlineCiphertext }
            : {}),
          ...(params.inlinePlaintext !== undefined
            ? { inlinePlaintext: params.inlinePlaintext }
            : {}),
          ...(params.blobStorageId !== undefined
            ? { blobStorageId: params.blobStorageId }
            : {}),
          byteLength: params.byteLength,
          payloadSha256: params.payloadSha256,
          revokeSalt: params.revokeSalt,
          revokeTokenHash: params.revokeTokenHash,
          ...(params.publicTitle !== undefined
            ? { publicTitle: params.publicTitle }
            : {}),
          ...(params.publicProject !== undefined
            ? { publicProject: params.publicProject }
            : {}),
          ...(params.publicStepCount !== undefined
            ? { publicStepCount: params.publicStepCount }
            : {}),
          ...(params.publicTurnCount !== undefined
            ? { publicTurnCount: params.publicTurnCount }
            : {}),
          ...(params.publicModelNames !== undefined
            ? { publicModelNames: params.publicModelNames }
            : {}),
          createdAtMs: params.createdAtMs,
          ...(params.expiresAtMs !== undefined
            ? { expiresAtMs: params.expiresAtMs }
            : {}),
        })
        .pipe(Effect.orDie);

      const inserted = yield* reader
        .table("sharedSessionSnapshots")
        .get(id)
        .pipe(Effect.orDie);
      return inserted;
    }),
);

const getActiveShareInternal = FunctionImpl.make(
  schema,
  sharesSpec,
  "getActiveShareInternal",
  ({ shareId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const storage = yield* Storage;
      const now = resolveNowMs(nowMs);
      const rows = yield* reader
        .table("sharedSessionSnapshots")
        .index("by_share_id", (q) => q.eq("shareId", shareId))
        .take(1)
        .pipe(Effect.orDie);
      const doc = rows[0];
      if (!doc) return null;
      if (doc.revokedAtMs !== undefined) return null;
      if (doc.expiresAtMs !== undefined && now >= doc.expiresAtMs) return null;

      let blobUrl: string | null = null;
      if (doc.blobStorageId !== undefined) {
        blobUrl = yield* storage.getUrl(doc.blobStorageId).pipe(
          Effect.map((u) => u.toString()),
          Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
        );
      }
      return { doc, blobUrl };
    }),
);

const deleteShareInternal = FunctionImpl.make(
  schema,
  sharesSpec,
  "deleteShareInternal",
  ({ shareId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const rows = yield* reader
        .table("sharedSessionSnapshots")
        .index("by_share_id", (q) => q.eq("shareId", shareId))
        .take(1)
        .pipe(Effect.orDie);
      const doc = rows[0];
      if (!doc) return { deleted: false };
      if (doc.blobStorageId !== undefined) {
        yield* storage.delete(doc.blobStorageId).pipe(Effect.ignore);
      }
      yield* writer
        .table("sharedSessionSnapshots")
        .delete(doc._id)
        .pipe(Effect.orDie);
      return { deleted: true };
    }),
);

const cleanupExpiredSharesInternal = FunctionImpl.make(
  schema,
  sharesSpec,
  "cleanupExpiredSharesInternal",
  ({ nowMs, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storage = yield* Storage;
      const now = resolveNowMs(nowMs);
      const cap =
        limit !== undefined && Number.isFinite(limit)
          ? Math.min(200, Math.max(1, Math.floor(limit)))
          : 100;
      const rows = yield* reader
        .table("sharedSessionSnapshots")
        .index("by_expires_at", (q) => q.gt("expiresAtMs", 0).lte("expiresAtMs", now))
        .take(cap)
        .pipe(Effect.orDie);
      let deletedCount = 0;
      for (const doc of rows) {
        if (doc.blobStorageId !== undefined) {
          yield* storage.delete(doc.blobStorageId).pipe(Effect.ignore);
        }
        yield* writer
          .table("sharedSessionSnapshots")
          .delete(doc._id)
          .pipe(Effect.orDie);
        deletedCount += 1;
      }
      return { deletedCount };
    }),
);

export default GroupImpl.make(schema, sharesSpec).pipe(
  Layer.provide(generateShareUploadUrlInternal),
  Layer.provide(createShareInternal),
  Layer.provide(getActiveShareInternal),
  Layer.provide(deleteShareInternal),
  Layer.provide(cleanupExpiredSharesInternal),
  GroupImpl.finalize,
);
